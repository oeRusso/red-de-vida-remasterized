import { addDays, BLOOD_TYPES, type BloodType } from "../rules";

/*
 * Reservas estimadas de glóbulos rojos por grupo. La base no guarda inventario ni
 * consumo, así que se simula un inventario por grupo:
 *   - entra cada donación registrada;
 *   - cada día se usa la demanda del grupo, empezando por lo más viejo;
 *   - lo que cumple 42 días (lo que dura un glóbulo rojo refrigerado) vence.
 * La demanda es el ritmo de donación de la red en los últimos 90 días, repartido según la
 * proporción de cada grupo en la población. Las próximas dos semanas siguen la misma
 * simulación, con lo que se espera de las citas pendientes según el modelo de asistencia.
 * La tendencia sale de un suavizado de Holt sobre las donaciones semanales del grupo.
 */

export const SHELF_LIFE_DAYS = 42;
export const HORIZON_DAYS = 14;
const DEMAND_WINDOW_DAYS = 90;
/** Días simulados antes de hoy: alcanza para que el inventario se estabilice. */
const WARMUP_DAYS = 150;
/** La red usa un poco menos de lo que junta: en promedio, el stock no se agota. */
const DEMAND_FACTOR = 0.95;
const TREND_WEEKS = 12;

/** Proporción de cada grupo en la demanda. Valores de referencia ficticios para la demo. */
export const DEMAND_SHARE: Record<BloodType, number> = {
  "O+": 0.45, "A+": 0.3, "B+": 0.09, "O-": 0.06, "A-": 0.04, "AB+": 0.03, "B-": 0.02, "AB-": 0.01,
};

/** Quién puede donar glóbulos rojos a quién: para sumar donantes compatibles a una convocatoria. */
export const CAN_DONATE_TO: Record<BloodType, BloodType[]> = {
  "O-": [...BLOOD_TYPES],
  "O+": ["O+", "A+", "B+", "AB+"],
  "A-": ["A-", "A+", "AB-", "AB+"],
  "A+": ["A+", "AB+"],
  "B-": ["B-", "B+", "AB-", "AB+"],
  "B+": ["B+", "AB+"],
  "AB-": ["AB-", "AB+"],
  "AB+": ["AB+"],
};

export type StockStatus = "critico" | "bajo" | "ok";
export type Trend = "sube" | "estable" | "baja";

export type StockRow = {
  bloodType: BloodType;
  units: number;
  dailyDemand: number;
  coverageDays: number;
  expiringSoon: number;
  expectedIncoming: number;
  projectedUnits: number;
  projectedCoverageDays: number;
  status: StockStatus;
  trend: Trend;
  weekly: number[];
};

export type DonationPoint = { date: string; bloodType: BloodType };
export type ExpectedPoint = { bloodType: BloodType; probability: number };

const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Suavizado exponencial doble de Holt: nivel y pendiente. Devuelve la pendiente final por período. */
export function holtSlope(series: number[], alpha = 0.5, beta = 0.3) {
  if (series.length < 2) return 0;
  let level = series[0];
  let slope = series[1] - series[0];
  for (let i = 1; i < series.length; i++) {
    const previous = level;
    level = alpha * series[i] + (1 - alpha) * (level + slope);
    slope = beta * (level - previous) + (1 - beta) * slope;
  }
  return slope;
}

export const statusFor = (coverageDays: number): StockStatus => (coverageDays < 3 ? "critico" : coverageDays < 7 ? "bajo" : "ok");

type Batch = { date: string; units: number };

/** Un día de inventario: usa la demanda empezando por lo más viejo y descarta lo vencido. */
function step(batches: Batch[], day: string, demand: number) {
  const expiry = addDays(day, -SHELF_LIFE_DAYS);
  let expired = 0;
  while (batches.length > 0 && batches[0].date <= expiry) expired += batches.shift()!.units;
  let need = demand;
  while (need > 0 && batches.length > 0) {
    const used = Math.min(need, batches[0].units);
    batches[0].units -= used;
    need -= used;
    if (batches[0].units <= 1e-9) batches.shift();
  }
  return { expired, unmet: need };
}

const total = (batches: Batch[]) => batches.reduce((sum, batch) => sum + batch.units, 0);

export function analyzeStock(donations: DonationPoint[], pending: ExpectedPoint[], today: string): StockRow[] {
  const demandStart = addDays(today, -DEMAND_WINDOW_DAYS);
  const networkDaily = donations.filter((donation) => donation.date > demandStart && donation.date <= today).length / DEMAND_WINDOW_DAYS;
  const expiryCut = addDays(today, -(SHELF_LIFE_DAYS - HORIZON_DAYS));

  return BLOOD_TYPES.map((bloodType) => {
    const own = donations.filter((donation) => donation.bloodType === bloodType && donation.date <= today);
    const perDay = new Map<string, number>();
    for (const donation of own) perDay.set(donation.date, (perDay.get(donation.date) ?? 0) + 1);
    const dailyDemand = Math.max(networkDaily * DEMAND_SHARE[bloodType] * DEMAND_FACTOR, 0.05);

    const batches: Batch[] = [];
    for (let day = addDays(today, -WARMUP_DAYS); day <= today; day = addDays(day, 1)) {
      const arrived = perDay.get(day);
      if (arrived) batches.push({ date: day, units: arrived });
      step(batches, day, dailyDemand);
    }
    const units = total(batches);
    const expiringSoon = batches.filter((batch) => batch.date <= expiryCut).reduce((sum, batch) => sum + batch.units, 0);

    const expectedIncoming = pending.filter((item) => item.bloodType === bloodType).reduce((sum, item) => sum + item.probability, 0);
    const projection = batches.map((batch) => ({ ...batch }));
    for (let offset = 1; offset <= HORIZON_DAYS; offset++) {
      const day = addDays(today, offset);
      projection.push({ date: day, units: expectedIncoming / HORIZON_DAYS });
      step(projection, day, dailyDemand);
    }
    const projectedUnits = total(projection);

    const weekly = Array.from({ length: TREND_WEEKS }, (_, week) => {
      const end = addDays(today, -7 * (TREND_WEEKS - 1 - week));
      const start = addDays(end, -7);
      return own.filter((donation) => donation.date > start && donation.date <= end).length;
    });
    const slope = holtSlope(weekly);
    const average = weekly.reduce((sum, value) => sum + value, 0) / weekly.length || 1;
    const trend: Trend = slope > 0.1 * average ? "sube" : slope < -0.1 * average ? "baja" : "estable";

    const projectedCoverageDays = projectedUnits / dailyDemand;
    return {
      bloodType,
      units: round(units),
      dailyDemand: round(dailyDemand, 2),
      coverageDays: round(units / dailyDemand),
      expiringSoon: round(expiringSoon),
      expectedIncoming: round(expectedIncoming),
      projectedUnits: round(projectedUnits),
      projectedCoverageDays: round(projectedCoverageDays),
      // Se juzga por lo que va a haber, no por lo que hay hoy.
      status: statusFor(projectedCoverageDays),
      trend,
      weekly,
    };
  });
}

export const STATUS_LABELS: Record<StockStatus, string> = { critico: "Crítico", bajo: "Bajo", ok: "Suficiente" };
export const TREND_LABELS: Record<Trend, string> = { sube: "en aumento", estable: "estable", baja: "en baja" };

/**
 * Resumen y convocatoria sin IA: el respaldo cuando el modelo no responde. Usa los mismos
 * números agregados que recibe el modelo.
 */
export function stockSummaryTemplate(rows: StockRow[]) {
  const short = rows.filter((row) => row.status !== "ok").sort((a, b) => a.projectedCoverageDays - b.projectedCoverageDays);
  if (short.length === 0) {
    return {
      resumen: "Todos los grupos tienen reservas suficientes para las próximas dos semanas, contando las citas ya agendadas.",
      invitacion: "Hola, {nombre}: gracias por ser parte de Red de Vida. Cuando quieras volver a donar, tienes turnos disponibles en todas nuestras sedes.",
    };
  }
  const list = short.map((row) => `${row.bloodType} (${String(row.projectedCoverageDays).replace(".", ",")} días, ${STATUS_LABELS[row.status].toLowerCase()})`).join(", ");
  const groups = short.map((row) => row.bloodType).join(" y ");
  return {
    resumen: `En dos semanas, con las citas ya agendadas, la cobertura queda corta en ${list}. Conviene convocar ya a donantes compatibles que puedan volver a donar.`,
    invitacion: `Hola, {nombre}: en Red de Vida necesitamos sangre ${groups} en los próximos días y tú ya puedes volver a donar. Elige sede y horario en la app: te toma tres minutos y puede ayudar a tres personas. ¡Gracias!`,
  };
}
