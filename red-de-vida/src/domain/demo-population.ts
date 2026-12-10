import {
  addDays,
  type BloodType,
  DONATION_INTERVAL_MONTHS,
  type Gender,
  addMonths,
  type OperatingHours,
  slotsForDate,
} from "./rules";

/*
 * Población ficticia de la demo: donantes `donanteN@reddevida.test` con un año de citas y
 * donaciones, más citas pendientes para hoy y las próximas dos semanas. Todo se guarda en
 * la base. Es determinista (misma semilla, mismos datos), así que regenerar o completar
 * no duplica nada.
 *
 * Los patrones son inventados pero plausibles, para que el panel y los analizadores
 * tengan algo que mostrar: quien dona por primera vez y quien reserva con mucha
 * anticipación falta más; los sábados temprano, también.
 */

export const POPULATION_SIZE = 300;
export const HISTORY_DAYS = 365;
export const UPCOMING_DAYS = 14;
export const FICTIONAL_DONOR_PATTERN = /^donante\d+@reddevida\.test$/;
export const fictionalDonorEmail = (index: number) => `donante${index}@reddevida.test`;

export const FIRST_NAMES: Record<Gender, readonly string[]> = {
  Female: ["Lucía", "Martina", "Valentina", "Camila", "Julieta", "Sofía", "Florencia", "Agustina", "Paula", "Micaela", "Carolina", "Rocío", "Daniela", "Milagros", "Antonella", "Belén"],
  Male: ["Tomás", "Mateo", "Joaquín", "Facundo", "Nicolás", "Santiago", "Lautaro", "Bruno", "Gonzalo", "Matías", "Franco", "Ignacio", "Lucas", "Ramiro", "Emiliano", "Federico"],
};
export const LAST_NAMES = [
  "Ferreyra", "Quiroga", "Medina", "Acosta", "Benítez", "Sosa", "Ríos", "Molina", "Herrera", "Godoy", "Paz", "Ledesma",
  "Vera", "Ojeda", "Cabrera", "Aguirre", "Navarro", "Luna", "Ponce", "Correa", "Domínguez", "Villalba", "Funes", "Arce",
] as const;

/** Proporciones aproximadas de la población: más O+ y A+, pocos negativos. */
export const BLOOD_TYPE_WEIGHTS: [BloodType, number][] = [
  ["O+", 45], ["A+", 30], ["B+", 9], ["O-", 5], ["A-", 4], ["AB+", 4], ["B-", 2], ["AB-", 1],
];

/* ---------- Azar determinista ---------- */

/** Hash FNV-1a de 32 bits: semilla estable a partir de un texto. */
export function hashString(text: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32: generador chico y suficiente para datos de demo. */
export function rng(seed: number | string) {
  let state = typeof seed === "string" ? hashString(seed) : seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Un número en [0, 1) que depende solo del texto. */
export const unitHash = (text: string) => rng(text)();

type Random = () => number;
const int = (random: Random, min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const pick = <T,>(random: Random, items: readonly T[]) => items[Math.floor(random() * items.length)];

function pickWeighted<T>(random: Random, entries: [T, number][]) {
  let roll = random() * entries.reduce((total, [, weight]) => total + weight, 0);
  for (const [value, weight] of entries) {
    if (roll < weight) return value;
    roll -= weight;
  }
  return entries[0][0];
}

/* ---------- Donantes ---------- */

export type DonorTraits = {
  /** Qué tan cumplidor es: de -1.5 (falta seguido) a 1.5. */
  reliability: number;
  /** Días extra que suele dejar pasar después del intervalo mínimo. */
  extraGapDays: number;
  /** Reserva con mucha anticipación. */
  plansAhead: boolean;
};

/** Los rasgos salen del email: así el proceso diario los reconstruye sin guardarlos. */
export function donorTraits(email: string): DonorTraits {
  const random = rng(`rasgos:${email}`);
  return {
    reliability: (random() + random() + random()) - 1.5,
    extraGapDays: int(random, 0, 45),
    plansAhead: random() < 0.25,
  };
}

export type FictionalDonor = {
  index: number;
  email: string;
  firstName: string;
  lastName: string;
  gender: Gender;
  bloodType: BloodType;
  birthday: string;
  /** Sede habitual, por posición en la lista de sedes. */
  homeInstitution: number;
  /** Días antes de hoy de su primera cita: los recientes llegan como primerizos. */
  startsDaysAgo: number;
};

export function fictionalDonor(index: number, today: string, institutions: number): FictionalDonor {
  const random = rng(`donante:${index}`);
  const gender: Gender = random() < 0.5 ? "Female" : "Male";
  const isNew = random() < 0.15;
  return {
    index,
    email: fictionalDonorEmail(index),
    firstName: pick(random, FIRST_NAMES[gender]),
    lastName: pick(random, LAST_NAMES),
    gender,
    bloodType: pickWeighted(random, BLOOD_TYPE_WEIGHTS),
    birthday: addMonths(today, -12 * int(random, 19, 64) - int(random, 0, 11)),
    homeInstitution: int(random, 0, Math.max(0, institutions - 1)),
    startsDaysAgo: isNew ? int(random, 5, 50) : int(random, 200, HISTORY_DAYS),
  };
}

/* ---------- Cuándo una cita se concreta ---------- */

export type AttendanceFeatures = {
  reliability: number;
  /** Días entre la reserva y la cita. */
  leadDays: number;
  firstTime: boolean;
  saturday: boolean;
  earlyMorning: boolean;
};

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** El "mundo" de la demo. El modelo de riesgo no la conoce: la aprende de los datos. */
export function completionProbability(features: AttendanceFeatures) {
  return sigmoid(
    2.1 +
      0.9 * features.reliability -
      0.045 * features.leadDays -
      (features.firstTime ? 0.9 : 0) -
      (features.saturday ? 0.35 : 0) -
      (features.earlyMorning ? 0.25 : 0),
  );
}

/** Resultado fijo por cita: el proceso diario llega a lo mismo que la generación inicial. */
export const willComplete = (appointmentKey: string, features: AttendanceFeatures) =>
  unitHash(`asiste:${appointmentKey}`) < completionProbability(features);

/* ---------- Historia ---------- */

export type InstitutionSlots = { operatingHours: OperatingHours };

export type PlannedAppointment = {
  key: string;
  institution: number;
  date: string;
  time: string;
  /** Día de la reserva (para el timestamp del _id). */
  bookedOn: string;
  status: "Completed" | "Cancelled" | "Pending";
};

/** Primer día abierto desde `from` en la sede, con un turno elegido por el azar. */
function openSlot(random: Random, hours: OperatingHours, from: string, maxDays = 10) {
  for (let offset = 0; offset < maxDays; offset++) {
    const day = addDays(from, offset);
    const slots = slotsForDate(hours, day);
    if (slots.length > 0) return { date: day, time: pick(random, slots) };
  }
  return null;
}

const weekday = (dateKey: string) => new Date(`${dateKey}T00:00:00.000Z`).getUTCDay();

/**
 * Citas de un donante desde su primera visita hasta dentro de `UPCOMING_DAYS`.
 * - Antes de ayer: completadas o canceladas según `willComplete`.
 * - Ayer: las que se concretaron, completadas; las otras quedan pendientes "por
 *   confirmar", como en una sede real, y la caducidad las cancela.
 * - Desde hoy: pendientes. Como mucho una por donante, igual que la regla de negocio.
 */
export function simulateDonor(donor: FictionalDonor, institutions: InstitutionSlots[], today: string): PlannedAppointment[] {
  if (institutions.length === 0) return [];
  const random = rng(`historia:${donor.email}`);
  const traits = donorTraits(donor.email);
  const yesterday = addDays(today, -1);
  const horizon = addDays(today, UPCOMING_DAYS);
  const planned: PlannedAppointment[] = [];

  let cursor = addDays(today, -donor.startsDaysAgo);
  let completed = 0;
  while (cursor <= horizon) {
    const institution = random() < 0.75 ? donor.homeInstitution : int(random, 0, institutions.length - 1);
    const slot = openSlot(random, institutions[institution].operatingHours, cursor);
    if (!slot || slot.date > horizon) break;

    const leadDays = traits.plansAhead ? int(random, 15, 35) : int(random, 1, 14);
    const bookedOn = addDays(slot.date, -leadDays);
    // Nadie reserva en el futuro: lo que aún no se reservó, no existe.
    if (bookedOn > today) break;

    const key = `${donor.email}:${slot.date}`;
    const features: AttendanceFeatures = {
      reliability: traits.reliability,
      leadDays,
      firstTime: completed === 0,
      saturday: weekday(slot.date) === 6,
      earlyMorning: slot.time < "09:00",
    };
    const completes = willComplete(key, features);

    let status: PlannedAppointment["status"];
    if (slot.date >= today) status = "Pending";
    else if (slot.date === yesterday) status = completes ? "Completed" : "Pending";
    else status = completes ? "Completed" : "Cancelled";

    planned.push({ key, institution, date: slot.date, time: slot.time, bookedOn, status });
    if (status === "Pending") break;

    if (status === "Completed") {
      completed++;
      cursor = addDays(addMonths(slot.date, DONATION_INTERVAL_MONTHS[donor.gender]), traits.extraGapDays + int(random, 0, 20));
    } else {
      // Quien falta suele reprogramar en unas semanas; a veces tarda más.
      cursor = addDays(slot.date, random() < 0.8 ? int(random, 4, 30) : int(random, 45, 120));
    }
  }
  return planned;
}
