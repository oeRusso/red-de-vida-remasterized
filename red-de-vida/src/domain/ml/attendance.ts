import { auc, contributions, type LogisticModel, predict, type Sample, standardize, train } from "./logistic";

/*
 * Riesgo de que una cita no termine en donación. El esquema no distingue una ausencia de
 * una cancelación (las dos quedan `Cancelled`), así que se predice eso: turno reservado
 * que no se concreta. Para la sede es lo mismo: un lugar que no produjo sangre.
 */

export type AttendanceRecord = {
  id: string;
  donorId: string;
  /** Día de la cita y de la reserva, como dateKey. */
  date: string;
  bookedOn: string;
  time: string;
  status: "Pending" | "Completed" | "Cancelled";
};

export const FEATURES = [
  { key: "historial", label: "Pocas citas concretadas antes", direction: -1 },
  { key: "primeraVez", label: "Primera donación", direction: 1 },
  { key: "anticipacion", label: "Reservó con mucha anticipación", direction: 1 },
  { key: "sabado", label: "Es sábado", direction: 1 },
  { key: "temprano", label: "Turno antes de las 9", direction: 1 },
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/** Tasa de concreción previa con suavizado bayesiano (2 aciertos sobre 3 de partida). */
const PRIOR_HITS = 2;
const PRIOR_TOTAL = 3;

/**
 * Variables de cada cita, usando solo lo que se sabía antes de ella: el historial del
 * donante se cuenta hasta el día anterior, para no filtrar el resultado.
 */
export function buildFeatures(records: AttendanceRecord[]) {
  const byDonor = new Map<string, AttendanceRecord[]>();
  for (const record of records) byDonor.set(record.donorId, [...(byDonor.get(record.donorId) ?? []), record]);

  const features = new Map<string, number[]>();
  for (const list of byDonor.values()) {
    list.sort((a, b) => (a.date === b.date ? a.time.localeCompare(b.time) : a.date.localeCompare(b.date)));
    let completed = 0;
    let resolved = 0;
    for (const record of list) {
      const rate = (completed + PRIOR_HITS) / (resolved + PRIOR_TOTAL);
      const weekday = new Date(`${record.date}T00:00:00Z`).getUTCDay();
      features.set(record.id, [rate, completed === 0 ? 1 : 0, Math.max(0, daysBetween(record.bookedOn, record.date)), weekday === 6 ? 1 : 0, record.time < "09:00" ? 1 : 0]);
      if (record.status !== "Pending") {
        resolved++;
        if (record.status === "Completed") completed++;
      }
    }
  }
  return features;
}

export const MIN_TRAINING_SAMPLES = 50;

/** Pesos de partida, en la escala estandarizada, para cuando todavía no hay datos. */
const FALLBACK_MODEL: LogisticModel = {
  weights: [0.6, -0.3, -0.4, -0.15, -0.1],
  bias: 1.2,
  means: [0.67, 0.3, 7, 0.15, 0.2],
  scales: [0.15, 0.45, 7, 0.35, 0.4],
};

export type AttendanceModel = {
  model: LogisticModel;
  trained: boolean;
  samples: number;
  /** AUC sobre el 20 % reservado; null si no alcanzó para medir. */
  auc: number | null;
  baseRate: number;
};

/** Reparto estable entrenamiento/validación: depende solo del id. */
const isHoldout = (id: string) => {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return hash % 5 === 0;
};

export function trainAttendanceModel(records: AttendanceRecord[], today: string): AttendanceModel {
  const features = buildFeatures(records);
  // Solo citas resueltas y ya pasadas: una cancelada a futuro todavía puede ser cualquier cosa.
  const resolved = records.filter((record) => record.status !== "Pending" && record.date < today);
  const samples = resolved.map((record) => ({ id: record.id, x: features.get(record.id)!, y: (record.status === "Completed" ? 1 : 0) as 0 | 1 }));
  const baseRate = samples.length ? samples.filter((sample) => sample.y === 1).length / samples.length : 0;

  if (samples.length < MIN_TRAINING_SAMPLES) {
    return { model: FALLBACK_MODEL, trained: false, samples: samples.length, auc: null, baseRate };
  }
  const trainSet: Sample[] = samples.filter((sample) => !isHoldout(sample.id));
  const holdout = samples.filter((sample) => isHoldout(sample.id));
  const model = train(trainSet);
  const score = holdout.length ? auc(holdout.map((sample) => predict(model, sample.x)), holdout.map((sample) => sample.y)) : null;
  // Para predecir se reentrena con todo: la validación ya dijo cuánto confiar.
  return { model: train(samples), trained: true, samples: samples.length, auc: score, baseRate };
}

export type RiskLevel = "bajo" | "medio" | "alto";

export type AttendanceRisk = { id: string; risk: number; level: RiskLevel; reasons: string[] };

export const riskLevel = (risk: number): RiskLevel => (risk >= 0.35 ? "alto" : risk >= 0.2 ? "medio" : "bajo");

/** Riesgo de cada cita pendiente y las dos razones que más lo empujan hacia arriba. */
export function scorePending(records: AttendanceRecord[], trained: AttendanceModel): AttendanceRisk[] {
  const features = buildFeatures(records);
  return records
    .filter((record) => record.status === "Pending")
    .map((record) => {
      const x = features.get(record.id)!;
      const risk = 1 - predict(trained.model, x);
      const scaled = standardize(trained.model, x);
      // Una razón cuenta solo si empuja hacia la ausencia y el dato está del lado que su
      // etiqueta describe: así un peso aprendido al revés no produce una frase falsa.
      const reasons = contributions(trained.model, x)
        .map((value, j) => ({ value, label: FEATURES[j].label, onRiskySide: Math.sign(scaled[j]) === FEATURES[j].direction }))
        .filter((item) => item.value < -0.05 && item.onRiskySide)
        .sort((a, b) => a.value - b.value)
        .slice(0, 2)
        .map((item) => item.label);
      return { id: record.id, risk, level: riskLevel(Math.round(risk * 100) / 100), reasons }; // el nivel coincide con el porcentaje que se muestra
    });
}

/** Unidades que se esperan de las citas pendientes de los próximos días. */
export function expectedDonations(risks: AttendanceRisk[]) {
  return risks.reduce((sum, item) => sum + (1 - item.risk), 0);
}
