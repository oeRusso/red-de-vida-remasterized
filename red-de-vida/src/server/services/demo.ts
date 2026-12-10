import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import mongoose from "mongoose";
import { DEMO_EMAIL_DOMAIN, DEMO_EMAIL_PATTERN, DEMO_EMAIL_PREFIX, DEMO_TTL_HOURS, isDemoEmail, isFictionalEmail } from "@/domain/demo";
import { BLOOD_TYPE_WEIGHTS, FIRST_NAMES, LAST_NAMES } from "@/domain/demo-population";
import { addMonths, todayKey } from "@/domain/rules";
import { connectDB } from "../db";
import { addStarterHistory } from "../demo-population";
import { DomainError } from "../errors";
import { Appointment, Institution, User } from "../models";
import { confirmAppointment } from "./appointments";
import { ensureDemoActivity } from "./demo-activity";
import { deleteUser } from "./users";

/*
 * Cuenta propia para cada visitante del portfolio. Llega con historia, para que se vean
 * puntos, nivel y medallas, y a una donación de la medalla 3: puede agendar, simular que
 * asistió y ver cómo se desbloquea.
 */

const pick = <T,>(items: readonly T[]) => items[randomInt(items.length)];

function pickWeighted<T>(entries: [T, number][]): T {
  let roll = randomInt(entries.reduce((total, [, weight]) => total + weight, 0));
  for (const [value, weight] of entries) {
    if (roll < weight) return value;
    roll -= weight;
  }
  return entries[0][0];
}

export async function createDemoDonor() {
  await connectDB();
  if (!(await Institution.exists({}))) throw new DomainError(503, "La demo todavía no tiene sedes cargadas.");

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
  await addStarterHistory(user, today);
  // La primera visita también pone en marcha la población ficticia del día.
  await ensureDemoActivity();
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

/**
 * La cuenta demo también hace de administradora, pero solo sobre datos inventados: citas
 * de donantes ficticios o de cuentas demo. Las de personas reales quedan fuera.
 */
export async function demoCanManageAppointment(userId: string, appointmentId: string) {
  if (!mongoose.isValidObjectId(appointmentId) || !(await isDemoUser(userId))) return false;
  const appointment = await Appointment.findById(appointmentId)
    .select("userId")
    .populate<{ userId: { email: string } | null }>("userId", "email")
    .lean();
  return Boolean(appointment?.userId && isFictionalEmail(appointment.userId.email));
}
