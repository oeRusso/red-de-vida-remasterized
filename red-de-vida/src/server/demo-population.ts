/*
 * Vuelca en la base la población ficticia de `domain/demo-population.ts`. Sin "server-only"
 * a propósito: también lo usa `scripts/seed.mts`, que corre fuera de Next.
 *
 * `syncDemoPopulation` es idempotente: compara lo que la simulación dice que pasó hasta hoy
 * con lo que hay en la base y agrega solo lo que falta. Así la demo "avanza" sola cada día
 * sin cron: las citas de ayer se completan, aparecen reservas nuevas y la agenda de las
 * próximas dos semanas siempre tiene movimiento.
 */
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import {
  FICTIONAL_DONOR_PATTERN,
  fictionalDonor,
  type FictionalDonor,
  POPULATION_SIZE,
  simulateDonor,
} from "@/domain/demo-population";
import { DEMO_DONATION_MONTHS_AGO } from "@/domain/demo";
import {
  addDays,
  addMonths,
  type BloodType,
  nowAsWallClock,
  type OperatingHours,
  POINTS_PER_DONATION,
  slotsForDate,
  slotToDate,
  toDateKey,
  toTimeKey,
  todayKey,
} from "@/domain/rules";
import { isDuplicateKey } from "./errors";
import { Appointment, Award, Donation, Institution, User } from "./models";

type Id = mongoose.Types.ObjectId;
type InstitutionLite = { _id: Id; operatingHours: OperatingHours };

const DAY_MS = 24 * 60 * 60 * 1000;

/** _id con el momento de la reserva: el analizador de riesgo lee de ahí la anticipación. */
export function objectIdAt(moment: Date) {
  const seconds = Math.floor(Math.min(moment.getTime(), Date.now()) / 1000);
  return new mongoose.Types.ObjectId(seconds.toString(16).padStart(8, "0") + randomBytes(8).toString("hex"));
}

/** Reservas a las 10 de la mañana de Buenos Aires (13 UTC) del día indicado. */
const bookedAt = (dateKey: string) => new Date(`${dateKey}T13:00:00.000Z`);

/** Día de la reserva de una cita, en hora de Buenos Aires, a partir de su _id. */
export const bookingDay = (id: Id) => toDateKey(nowAsWallClock(id.getTimestamp()));

export const leadDaysOf = (id: Id, appointmentDate: Date) =>
  Math.max(0, Math.round((new Date(`${toDateKey(appointmentDate)}T00:00:00Z`).getTime() - new Date(`${bookingDay(id)}T00:00:00Z`).getTime()) / DAY_MS));

async function loadInstitutions() {
  // Orden estable: la simulación se refiere a las sedes por posición.
  return (await Institution.find().sort({ name: 1 }).select("operatingHours").lean()) as unknown as InstitutionLite[];
}

async function ensureDonors(today: string, institutions: number, size: number) {
  const existing = await User.find({ email: FICTIONAL_DONOR_PATTERN }).select("email gender").lean();
  const have = new Set(existing.map((user) => user.email));
  const missing: FictionalDonor[] = [];
  for (let index = 1; index <= size; index++) {
    const donor = fictionalDonor(index, today, institutions);
    if (!have.has(donor.email)) missing.push(donor);
  }
  if (missing.length > 0) {
    // Un solo hash de una clave al azar que nadie conoce: a estas cuentas no se entra.
    const password = await bcrypt.hash(randomBytes(24).toString("hex"), 10);
    await User.insertMany(
      missing.map((donor) => ({
        firstName: donor.firstName,
        lastName: donor.lastName,
        email: donor.email,
        password,
        birthday: new Date(`${donor.birthday}T00:00:00.000Z`),
        gender: donor.gender,
        bloodType: donor.bloodType,
        diseases: [],
      })),
    );
  }
  return missing.length;
}

type Confirm = (appointmentId: string) => Promise<unknown>;

export type SyncResult = { donorsCreated: number; appointments: number; donations: number; confirmed: number };

/**
 * @param confirm  Cómo confirmar una cita pendiente que ya ocurrió (en la app, el mismo
 *                 `confirmAppointment` que usa el administrador). Sin él, se saltean.
 */
export async function syncDemoPopulation({
  today = todayKey(),
  size = POPULATION_SIZE,
  confirm,
}: { today?: string; size?: number; confirm?: Confirm } = {}): Promise<SyncResult> {
  const result: SyncResult = { donorsCreated: 0, appointments: 0, donations: 0, confirmed: 0 };
  const institutions = await loadInstitutions();
  if (institutions.length === 0) return result;

  result.donorsCreated = await ensureDonors(today, institutions.length, size);
  const users = await User.find({ email: FICTIONAL_DONOR_PATTERN }).select("email gender bloodType").lean();
  const byEmail = new Map(users.map((user) => [user.email, user]));
  const appointments = await Appointment.find({ userId: { $in: users.map((user) => user._id) } })
    .select("userId appointmentDate status")
    .lean();

  const existingKeys = new Map<string, { id: Id; status: string }>();
  const hasPending = new Set<string>();
  for (const appointment of appointments) {
    existingKeys.set(`${appointment.userId}:${toDateKey(appointment.appointmentDate)}`, { id: appointment._id, status: appointment.status ?? "Pending" });
    if (appointment.status === "Pending") hasPending.add(String(appointment.userId));
  }

  const newAppointments: Record<string, unknown>[] = [];
  const newDonations: Record<string, unknown>[] = [];
  const pendingToInsert: { doc: Record<string, unknown>; hours: OperatingHours; date: string }[] = [];
  const toConfirm: string[] = [];
  const pointsByUser = new Map<string, number>();

  for (let index = 1; index <= size; index++) {
    const donor = fictionalDonor(index, today, institutions.length);
    const user = byEmail.get(donor.email);
    if (!user) continue;
    const userId = user._id as Id;
    const plan = simulateDonor({ ...donor, gender: user.gender as FictionalDonor["gender"] }, institutions, today);

    for (const item of plan) {
      const existing = existingKeys.get(`${userId}:${item.date}`);
      if (existing) {
        if (existing.status === "Pending" && item.status === "Completed") toConfirm.push(String(existing.id));
        continue;
      }
      const institution = institutions[item.institution];
      const doc = {
        _id: objectIdAt(bookedAt(item.bookedOn)),
        userId,
        institutionId: institution._id,
        appointmentDate: slotToDate(item.date, item.time),
        status: item.status,
      };
      if (item.status === "Pending") {
        if (hasPending.has(String(userId))) continue;
        hasPending.add(String(userId));
        pendingToInsert.push({ doc, hours: institution.operatingHours, date: item.date });
        continue;
      }
      newAppointments.push(doc);
      if (item.status === "Completed") {
        newDonations.push({
          _id: new mongoose.Types.ObjectId(),
          userId,
          institutionId: institution._id,
          donationDate: doc.appointmentDate,
          bloodType: user.bloodType as BloodType,
          notes: "Donación completada exitosamente",
        });
        pointsByUser.set(String(userId), (pointsByUser.get(String(userId)) ?? 0) + POINTS_PER_DONATION);
      }
    }
  }

  if (newAppointments.length > 0) await Appointment.insertMany(newAppointments);
  if (newDonations.length > 0) await Donation.insertMany(newDonations);

  // Las pendientes tienen índice único por turno: si el turno ya está tomado, se prueba otro del mismo día.
  const insertedPending: Record<string, unknown>[] = [];
  for (const { doc, hours, date } of pendingToInsert) {
    const preferred = toTimeKey(doc.appointmentDate as Date);
    const slots = [preferred, ...slotsForDate(hours, date).filter((time) => time !== preferred)];
    for (const time of slots) {
      try {
        const appointmentDate = slotToDate(date, time);
        await Appointment.create({ ...doc, appointmentDate });
        insertedPending.push({ ...doc, appointmentDate });
        break;
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
      }
    }
  }

  const allAppointments = [...newAppointments, ...insertedPending];
  result.appointments = allAppointments.length;
  result.donations = newDonations.length;

  await linkReferences(allAppointments, newDonations, pointsByUser);

  if (confirm) {
    for (const id of toConfirm) {
      try {
        await confirm(id);
        result.confirmed++;
      } catch {
        // Otro proceso la confirmó o canceló entretanto: no importa.
      }
    }
  }
  return result;
}

/** Referencias cruzadas que mantiene el esquema original, puntos y medallas. */
async function linkReferences(appointments: Record<string, unknown>[], donations: Record<string, unknown>[], pointsByUser: Map<string, number>) {
  const group = (items: Record<string, unknown>[], key: "userId" | "institutionId") => {
    const map = new Map<string, Id[]>();
    for (const item of items) {
      const owner = String(item[key]);
      map.set(owner, [...(map.get(owner) ?? []), item._id as Id]);
    }
    return map;
  };

  const userAppointments = group(appointments, "userId");
  const userDonations = group(donations, "userId");
  const users = new Set([...userAppointments.keys(), ...userDonations.keys()]);
  const awards = await Award.find().select("pointsRequired").lean();

  for (const userId of users) {
    const updated = await User.findByIdAndUpdate(
      userId,
      {
        $push: { appointments: { $each: userAppointments.get(userId) ?? [] }, donations: { $each: userDonations.get(userId) ?? [] } },
        $inc: { totalPoints: pointsByUser.get(userId) ?? 0 },
      },
      { returnDocument: "after" },
    )
      .select("totalPoints")
      .lean();
    const earned = awards.filter((award) => award.pointsRequired <= (updated?.totalPoints ?? 0)).map((award) => award._id);
    if (earned.length > 0) await User.updateOne({ _id: userId }, { $addToSet: { awards: { $each: earned } } });
  }

  const institutionAppointments = group(appointments, "institutionId");
  const institutionDonations = group(donations, "institutionId");
  for (const institutionId of new Set([...institutionAppointments.keys(), ...institutionDonations.keys()])) {
    await Institution.updateOne(
      { _id: institutionId },
      {
        $push: {
          appointments: { $each: institutionAppointments.get(institutionId) ?? [] },
          donations: { $each: institutionDonations.get(institutionId) ?? [] },
        },
      },
    );
  }
}

/* ---------- Historia inicial de una cuenta demo ---------- */

/** Primer día abierto desde `dateKey` y un turno de la mañana, para que la fecha sea creíble. */
function morningSlot(hours: OperatingHours, dateKey: string, random: () => number) {
  for (let offset = 0; offset < 7; offset++) {
    const day = addDays(dateKey, offset);
    const slots = slotsForDate(hours, day).slice(0, 6);
    if (slots.length > 0) return slotToDate(day, slots[Math.floor(random() * slots.length)]);
  }
  return slotToDate(dateKey, "09:00");
}

/**
 * Lo que trae una cuenta demo al nacer: 6 donaciones (180 puntos, medallas 1 y 2) y una
 * cita cancelada. La usan /demo y el seed, para `demo@reddevida.test`.
 */
export async function addStarterHistory(user: { _id: unknown; bloodType: string }, today = todayKey()) {
  const institutions = await loadInstitutions();
  if (institutions.length === 0) return;
  const random = Math.random;
  const userId = user._id as Id;
  const pickInstitution = () => institutions[Math.floor(random() * Math.min(institutions.length, 10))];

  const appointments: Record<string, unknown>[] = [];
  const donations: Record<string, unknown>[] = [];
  for (const monthsAgo of DEMO_DONATION_MONTHS_AGO) {
    const institution = pickInstitution();
    const date = morningSlot(institution.operatingHours, addMonths(today, -monthsAgo), random);
    appointments.push({ _id: objectIdAt(bookedAt(addDays(toDateKey(date), -3))), userId, institutionId: institution._id, appointmentDate: date, status: "Completed" });
    donations.push({
      _id: new mongoose.Types.ObjectId(),
      userId,
      institutionId: institution._id,
      donationDate: date,
      bloodType: user.bloodType,
      notes: "Donación completada exitosamente",
    });
  }
  const cancelledAt = pickInstitution();
  const cancelledDate = morningSlot(cancelledAt.operatingHours, addMonths(today, -7), random);
  appointments.push({ _id: objectIdAt(bookedAt(addDays(toDateKey(cancelledDate), -10))), userId, institutionId: cancelledAt._id, appointmentDate: cancelledDate, status: "Cancelled" });

  await Appointment.insertMany(appointments);
  await Donation.insertMany(donations);
  await linkReferences(appointments, donations, new Map([[String(userId), donations.length * POINTS_PER_DONATION]]));
}
