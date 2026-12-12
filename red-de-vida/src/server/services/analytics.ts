import "server-only";
import { isFictionalEmail } from "@/domain/demo";
import { type AttendanceModel, type AttendanceRecord, type AttendanceRisk, scorePending, trainAttendanceModel } from "@/domain/ml/attendance";
import { analyzeStock, CAN_DONATE_TO, HORIZON_DAYS, type StockRow } from "@/domain/ml/stock";
import { addDays, type BloodType, type Gender, nextEligibleDate, toDateKey, toTimeKey, todayKey } from "@/domain/rules";
import { connectDB } from "../db";
import { bookingDay } from "../demo-population";
import { Appointment, Donation, User } from "../models";
import { expireOverdueAppointments } from "./appointments";
import { ensureDemoActivity } from "./demo-activity";

/*
 * Analizadores del panel: riesgo de que una cita no se concrete y reservas por grupo.
 * Todo se calcula en el proceso, sin servicios externos. El modelo se reentrena como
 * mucho una vez por hora: con unos miles de citas tarda milisegundos.
 */

const MODEL_TTL_MS = 60 * 60 * 1000;
let cached: { day: string; at: number; trained: AttendanceModel } | null = null;

async function loadRecords(): Promise<AttendanceRecord[]> {
  const appointments = await Appointment.find().select("userId appointmentDate status").lean();
  return appointments.map((appointment) => ({
    id: String(appointment._id),
    donorId: String(appointment.userId),
    date: toDateKey(appointment.appointmentDate),
    bookedOn: bookingDay(appointment._id),
    time: toTimeKey(appointment.appointmentDate),
    status: (appointment.status ?? "Pending") as AttendanceRecord["status"],
  }));
}

async function prepare() {
  await ensureDemoActivity();
  await expireOverdueAppointments();
  await connectDB();
  const today = todayKey();
  const records = await loadRecords();
  if (!cached || cached.day !== today || Date.now() - cached.at > MODEL_TTL_MS) {
    cached = { day: today, at: Date.now(), trained: trainAttendanceModel(records, today) };
  }
  return { today, records, trained: cached.trained };
}

export type ModelSummary = { trained: boolean; samples: number; auc: number | null; baseRate: number };

const summary = (trained: AttendanceModel): ModelSummary => ({
  trained: trained.trained,
  samples: trained.samples,
  auc: trained.auc,
  baseRate: trained.baseRate,
});

/** Riesgo de cada cita pendiente, por id. Para el listado del panel. */
export async function attendanceRisks() {
  const { records, trained } = await prepare();
  const risks = scorePending(records, trained);
  return { model: summary(trained), byId: new Map(risks.map((risk) => [risk.id, risk])) };
}

export type InviteCandidate = {
  id: string;
  name: string;
  email: string;
  bloodType: BloodType;
  lastDonation: string | null;
  /** Tasa de citas concretadas, suavizada. */
  reliability: number;
};

export type StockAnalysis = {
  today: string;
  rows: StockRow[];
  model: ModelSummary;
  candidates: Partial<Record<BloodType, InviteCandidate[]>>;
};

const CANDIDATES_PER_TYPE = 5;

/**
 * Reservas por grupo y, para los que van a faltar, donantes que ya pueden volver a donar:
 * del mismo grupo primero y después compatibles, sin cita pendiente ni enfermedades,
 * ordenados por cuánto cumplen. En modo demo solo aparecen donantes ficticios.
 */
export async function stockAnalysis({ demoMode }: { demoMode: boolean }): Promise<StockAnalysis> {
  const { today, records, trained } = await prepare();
  const horizon = addDays(today, HORIZON_DAYS);

  const [donations, users] = await Promise.all([
    Donation.find({ donationDate: { $gte: new Date(`${addDays(today, -200)}T00:00:00.000Z`) } })
      .select("donationDate bloodType")
      .lean(),
    User.find().select("firstName lastName email bloodType gender diseases").lean(),
  ]);
  const userById = new Map(users.map((user) => [String(user._id), user]));

  const risks = new Map<string, AttendanceRisk>(scorePending(records, trained).map((risk) => [risk.id, risk]));
  const pending = records
    .filter((record) => record.status === "Pending" && record.date >= today && record.date <= horizon)
    .flatMap((record) => {
      const user = userById.get(record.donorId);
      const risk = risks.get(record.id);
      return user && risk ? [{ bloodType: user.bloodType as BloodType, probability: 1 - risk.risk }] : [];
    });

  const rows = analyzeStock(
    donations.map((donation) => ({ date: toDateKey(donation.donationDate), bloodType: donation.bloodType as BloodType })),
    pending,
    today,
  );

  // Historial de cada donante: concreción y última donación.
  const stats = new Map<string, { completed: number; resolved: number; lastDonation: string | null; pending: boolean }>();
  for (const record of records) {
    const entry = stats.get(record.donorId) ?? { completed: 0, resolved: 0, lastDonation: null, pending: false };
    if (record.status === "Pending") entry.pending = true;
    else if (record.date < today) {
      entry.resolved++;
      if (record.status === "Completed") {
        entry.completed++;
        if (!entry.lastDonation || record.date > entry.lastDonation) entry.lastDonation = record.date;
      }
    }
    stats.set(record.donorId, entry);
  }

  const eligible = users.flatMap((user) => {
    const id = String(user._id);
    const entry = stats.get(id);
    if (entry?.pending || user.diseases.length > 0) return [];
    if (demoMode && !isFictionalEmail(user.email)) return [];
    const next = nextEligibleDate(user.gender as Gender, entry?.lastDonation ?? null);
    if (next && next > today) return [];
    return [
      {
        id,
        name: `${user.firstName} ${user.lastName}`,
        email: user.email,
        bloodType: user.bloodType as BloodType,
        lastDonation: entry?.lastDonation ?? null,
        reliability: ((entry?.completed ?? 0) + 2) / ((entry?.resolved ?? 0) + 3),
      },
    ];
  });

  const candidates: StockAnalysis["candidates"] = {};
  for (const row of rows.filter((item) => item.status !== "ok")) {
    const sameType = eligible.filter((donor) => donor.bloodType === row.bloodType);
    const compatible = eligible.filter((donor) => donor.bloodType !== row.bloodType && CAN_DONATE_TO[donor.bloodType].includes(row.bloodType));
    const byReliability = (a: InviteCandidate, b: InviteCandidate) => b.reliability - a.reliability;
    candidates[row.bloodType] = [...sameType.sort(byReliability), ...compatible.sort(byReliability)].slice(0, CANDIDATES_PER_TYPE);
  }

  return { today, rows, model: summary(trained), candidates };
}

export function resetAnalyticsCache() {
  cached = null;
}
