import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import mongoose from "mongoose";
import { DEMO_DONATION_MONTHS_AGO, DEMO_EMAIL_DOMAIN, DEMO_EMAIL_PATTERN, DEMO_EMAIL_PREFIX, DEMO_TTL_HOURS, isDemoEmail } from "@/domain/demo";
import {
  addDays,
  addMonths,
  type BloodType,
  type Gender,
  type OperatingHours,
  POINTS_PER_DONATION,
  slotsForDate,
  slotToDate,
  todayKey,
} from "@/domain/rules";
import { connectDB } from "../db";
import { DomainError } from "../errors";
import { Appointment, Award, Donation, Institution, User } from "../models";
import { confirmAppointment } from "./appointments";
import { deleteUser } from "./users";

/*
 * Cuenta propia para cada visitante del portfolio. Llega con historia, para que se vean
 * puntos, nivel y medallas, y a una donación de la medalla 3: puede agendar, simular que
 * asistió y ver cómo se desbloquea.
 */

const CANCELLED_MONTHS_AGO = 7;

const FIRST_NAMES: Record<Gender, string[]> = {
  Female: ["Lucía", "Martina", "Valentina", "Camila", "Julieta", "Sofía", "Florencia", "Agustina"],
  Male: ["Tomás", "Mateo", "Joaquín", "Facundo", "Nicolás", "Santiago", "Lautaro", "Bruno"],
};
const LAST_NAMES = ["Ferreyra", "Quiroga", "Medina", "Acosta", "Benítez", "Sosa", "Ríos", "Molina", "Herrera", "Godoy"];

/** Proporciones aproximadas de la población: la demo muestra sobre todo grupos frecuentes. */
const BLOOD_TYPE_WEIGHTS: [BloodType, number][] = [
  ["O+", 45], ["A+", 30], ["B+", 9], ["O-", 5], ["A-", 4], ["AB+", 4], ["B-", 2], ["AB-", 1],
];

const pick = <T,>(items: readonly T[]) => items[randomInt(items.length)];

function pickWeighted<T>(entries: [T, number][]): T {
  let roll = randomInt(entries.reduce((total, [, weight]) => total + weight, 0));
  for (const [value, weight] of entries) {
    if (roll < weight) return value;
    roll -= weight;
  }
  return entries[0][0];
}

type InstitutionLite = { _id: mongoose.Types.ObjectId; operatingHours: OperatingHours };

/** Primer día abierto desde `dateKey` y un turno de la mañana, para que la fecha sea creíble. */
function openSlot(institution: InstitutionLite, dateKey: string) {
  for (let offset = 0; offset < 7; offset++) {
    const day = addDays(dateKey, offset);
    const slots = slotsForDate(institution.operatingHours, day);
    if (slots.length > 0) return slotToDate(day, pick(slots.slice(0, 6)));
  }
  return slotToDate(dateKey, "09:00");
}

export async function createDemoDonor() {
  await connectDB();
  const institutions = (await Institution.find().select("operatingHours").limit(10).lean()) as unknown as InstitutionLite[];
  if (institutions.length === 0) throw new DomainError(503, "La demo todavía no tiene sedes cargadas.");

  const today = todayKey();
  const gender = pick(["Female", "Male"] as const);
  const user = await User.create({
    firstName: pick(FIRST_NAMES[gender]),
    lastName: pick(LAST_NAMES),
    email: `${DEMO_EMAIL_PREFIX}${randomBytes(6).toString("hex")}@${DEMO_EMAIL_DOMAIN}`,
    // Nadie la conoce: a la cuenta solo se entra por /demo.
    password: `${randomBytes(24).toString("base64url")}Aa1`,
    birthday: new Date(`${addMonths(today, -12 * (26 + randomInt(14)))}T00:00:00.000Z`),
    gender,
    bloodType: pickWeighted(BLOOD_TYPE_WEIGHTS),
    diseases: [],
  });

  type Ref = mongoose.Types.ObjectId;
  const donations: { _id: Ref; userId: Ref; institutionId: Ref; donationDate: Date; bloodType: string; notes: string }[] = [];
  const appointments: { _id: Ref; userId: Ref; institutionId: Ref; appointmentDate: Date; status: string }[] = [];
  for (const monthsAgo of DEMO_DONATION_MONTHS_AGO) {
    const institution = pick(institutions);
    const date = openSlot(institution, addMonths(today, -monthsAgo));
    const appointment = { _id: new mongoose.Types.ObjectId(), userId: user._id, institutionId: institution._id, appointmentDate: date, status: "Completed" };
    appointments.push(appointment);
    donations.push({
      _id: new mongoose.Types.ObjectId(),
      userId: user._id,
      institutionId: institution._id,
      donationDate: date,
      bloodType: user.bloodType,
      notes: "Donación completada exitosamente",
    });
  }
  const cancelledAt = pick(institutions);
  appointments.push({
    _id: new mongoose.Types.ObjectId(),
    userId: user._id,
    institutionId: cancelledAt._id,
    appointmentDate: openSlot(cancelledAt, addMonths(today, -CANCELLED_MONTHS_AGO)),
    status: "Cancelled",
  });
  appointments.sort((a, b) => a.appointmentDate.getTime() - b.appointmentDate.getTime());

  const totalPoints = donations.length * POINTS_PER_DONATION;
  const awards = await Award.find({ pointsRequired: { $lte: totalPoints } }).select("_id").lean();

  await Promise.all([
    Appointment.insertMany(appointments),
    Donation.insertMany(donations),
    ...institutions.map((institution) =>
      Institution.updateOne(
        { _id: institution._id },
        {
          $push: {
            appointments: { $each: appointments.filter((a) => a.institutionId.equals(institution._id)).map((a) => a._id) },
            donations: { $each: donations.filter((d) => d.institutionId.equals(institution._id)).map((d) => d._id) },
          },
        },
      ),
    ),
    User.updateOne(
      { _id: user._id },
      {
        $set: {
          appointments: appointments.map((a) => a._id),
          donations: donations.map((d) => d._id),
          awards: awards.map((award) => award._id),
          totalPoints,
        },
      },
    ),
  ]);

  return { id: String(user._id), email: user.email };
}

const expiryCutoff = (now: Date) =>
  mongoose.Types.ObjectId.createFromTime(Math.floor(now.getTime() / 1000) - DEMO_TTL_HOURS * 60 * 60);

/**
 * Borra las cuentas demo vencidas. La antigüedad sale del _id, así que no hace falta un
 * campo nuevo. Se ejecuta al crear otra cuenta, como la caducidad de citas: sin cron.
 */
export async function purgeExpiredDemoUsers(now = new Date(), limit = 50) {
  await connectDB();
  const expired = await User.find({ email: DEMO_EMAIL_PATTERN, _id: { $lt: expiryCutoff(now) } })
    .select("_id")
    .limit(limit)
    .lean();
  for (const { _id } of expired) await deleteUser(String(_id)).catch(() => undefined);
  return expired.length;
}

export async function countActiveDemoUsers() {
  await connectDB();
  return User.countDocuments({ email: DEMO_EMAIL_PATTERN });
}

/** Verdadero solo si el usuario existe y su email (en la base, no en el token) es de la demo. */
export async function isDemoUser(userId: string) {
  if (!mongoose.isValidObjectId(userId)) return false;
  await connectDB();
  const user = await User.findById(userId).select("email").lean();
  return Boolean(user && isDemoEmail(user.email));
}

/**
 * "Simular que asistí": en la demo no hay un administrador que confirme. Solo para la
 * cita pendiente propia de una cuenta demo; el resto lo hace confirmAppointment, atómico.
 */
export async function completeDemoAppointment(userId: string, appointmentId: string) {
  if (!(await isDemoUser(userId))) throw new DomainError(403, "Solo las cuentas de demostración pueden simular una asistencia.");
  const appointment = await Appointment.findById(appointmentId).select("userId status").lean();
  if (!appointment || String(appointment.userId) !== userId) throw new DomainError(404, "Cita no encontrada.");
  if (appointment.status !== "Pending") throw new DomainError(409, "La cita ya fue completada o cancelada.");
  const result = await confirmAppointment(appointmentId);
  // confirmAppointment lanza si la cita cambió entretanto; esto solo acota el tipo.
  if (!result) throw new DomainError(409, "La cita ya fue completada o cancelada.");
  return result;
}
