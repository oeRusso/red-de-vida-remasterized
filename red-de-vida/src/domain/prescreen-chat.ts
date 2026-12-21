import {
  describeAgo,
  evaluatePrescreen,
  FACTOR_TYPES,
  type FactorType,
  MIN_WEIGHT_KG,
  PRESCREEN_FACTORS,
  type PrescreenFact,
  type PrescreenFacts,
  type PrescreenProfile,
  parseDuration,
} from "./prescreen";

/*
 * Chat de pre-donación. La conversación se guarda como datos (factores, edad, peso y
 * preguntas ya hechas), nunca como texto, y vive en el navegador. Estas funciones deciden
 * qué preguntar y entienden las respuestas cortas sin llamar al modelo. El veredicto
 * sigue siendo de `evaluatePrescreen`.
 */

/** Factores con plazo: sin fecha no se puede calcular hasta cuándo esperar. */
type DeferType = {
  [K in FactorType]: (typeof PRESCREEN_FACTORS)[K]["rule"]["kind"] extends "diferir" ? K : never;
}[FactorType];

const WHEN_QUESTIONS: Record<DeferType, string> = {
  tatuaje_piercing: "¿Hace cuánto te hiciste el tatuaje o el piercing?",
  parto: "¿Hace cuánto fue el parto, la cesárea o la pérdida?",
  fiebre_infeccion: "¿Hace cuánto te recuperaste de la fiebre o la infección? Si todavía tienes síntomas, dime «sigue».",
  antibioticos: "¿Hace cuánto tomaste la última dosis del antibiótico? Si todavía lo tomas, dime «sigue».",
  extraccion_dental: "¿Hace cuánto fue el tratamiento dental?",
  cirugia: "¿Hace cuánto fue la cirugía?",
  endoscopia: "¿Hace cuánto te hicieron la endoscopía o la colonoscopía?",
  transfusion: "¿Hace cuánto recibiste la transfusión?",
  vacuna: "¿Hace cuánto te vacunaste?",
  donacion_reciente: "¿Hace cuánto donaste sangre por última vez?",
};

/** Donde "sigue ahora" tiene sentido como respuesta. */
export const ONGOING_TYPES: readonly FactorType[] = ["fiebre_infeccion", "antibioticos"];

const isDeferType = (type: FactorType): type is DeferType => type in WHEN_QUESTIONS;

export type ChatQuestion =
  | { key: `hace:${DeferType}`; campo: "hace"; tipo: DeferType; texto: string }
  | { key: "edad"; campo: "edad"; texto: string }
  | { key: "peso"; campo: "peso"; texto: string }
  | { key: "otros"; campo: "otros"; texto: string };

export type QuestionKey = ChatQuestion["key"];

const FIXED_QUESTIONS = {
  edad: { key: "edad", campo: "edad", texto: "¿Cuántos años tienes?" },
  peso: { key: "peso", campo: "peso", texto: "¿Cuánto pesas, más o menos?" },
  otros: {
    key: "otros",
    campo: "otros",
    texto: "¿Algo más de los últimos meses? Por ejemplo, medicamentos, operaciones, viajes o vacunas. Si no, dime «nada más».",
  },
} as const satisfies Record<string, ChatQuestion>;

const questionKeys: QuestionKey[] = [...FACTOR_TYPES.filter(isDeferType).map((type) => `hace:${type}` as const), "edad", "peso", "otros"];
/** Para `z.enum`, que pide al menos un elemento. */
export const QUESTION_KEYS = questionKeys as [QuestionKey, ...QuestionKey[]];

export function questionByKey(key: QuestionKey): ChatQuestion {
  if (key.startsWith("hace:")) {
    const tipo = key.slice(5) as DeferType;
    return { key: `hace:${tipo}`, campo: "hace", tipo, texto: WHEN_QUESTIONS[tipo] };
  }
  return FIXED_QUESTIONS[key as keyof typeof FIXED_QUESTIONS];
}

/**
 * Lo próximo que conviene preguntar, o null si ya alcanza. Primero las fechas que faltan,
 * después edad (si no hay perfil) y peso, y una vez "¿algo más?". Cada pregunta se hace
 * una sola vez: "no sé" también cuenta como respuesta. Si ya no puede donar, no pregunta más.
 */
export function nextQuestion(
  facts: PrescreenFacts,
  today: string,
  profile: PrescreenProfile | null,
  asked: ReadonlySet<QuestionKey>,
): ChatQuestion | null {
  if (evaluatePrescreen(facts, today, profile).estado === "no_apto") return null;

  for (const fact of facts.factores) {
    if (!isDeferType(fact.tipo) || fact.actual || fact.hace) continue;
    // El historial ya sabe cuándo fue la última donación.
    if (fact.tipo === "donacion_reciente" && profile?.lastDonation) continue;
    const question = questionByKey(`hace:${fact.tipo}`);
    if (!asked.has(question.key)) return question;
  }
  if (!profile && facts.edad == null && !asked.has("edad")) return FIXED_QUESTIONS.edad;
  if (facts.pesoKg == null && !asked.has("peso")) return FIXED_QUESTIONS.peso;
  if (!asked.has("otros")) return FIXED_QUESTIONS.otros;
  return null;
}

/* ---------- Respuestas cortas, sin modelo ---------- */

export type QuickAnswer = { facts: PrescreenFacts; skipped: boolean };

// Sin \b: en JavaScript no reconoce el borde después de "é" o "ú" ("no sé", "aún").
const word = (alternatives: string) => new RegExp(`(?:^|[\\s,.!¿?])(?:${alternatives})(?=$|[\\s,.!?])`);
const SKIP = word("no s[eé]|no me acuerdo|no recuerdo|ni idea|prefiero no(?: decirlo)?|paso");
const ONGOING = word("sigue|sigo|todav[ií]a|a[uú]n|ahora|actualmente");
const NOTHING_ELSE = /^(no|nada|ninguno|ninguna|nop|eso es todo|es todo|listo)([\s,.!]+(nada|m[aá]s|gracias|eso es todo))*[\s.!]*$/;

/** Hasta este largo, la respuesta se toma como respuesta a la pregunta y nada más. */
export const QUICK_ANSWER_MAX = 32;

const normalize = (text: string) => text.toLowerCase().normalize("NFC").trim();

function parseNumber(text: string, min: number, max: number) {
  const match = text.match(/\b(\d{1,3}(?:[.,]\d+)?)\b/);
  if (!match) return null;
  const value = Number(match[1].replace(",", "."));
  return value >= min && value <= max ? value : null;
}

/**
 * Entiende una respuesta corta a la pregunta hecha. Devuelve null si no la entiende o si
 * es larga (puede traer más datos): entonces la lee el modelo. Con `anyLength`, se usa
 * como segunda pasada sobre lo que el modelo no completó.
 */
export function quickAnswer(
  question: ChatQuestion,
  text: string,
  facts: PrescreenFacts,
  { anyLength = false } = {},
): QuickAnswer | null {
  const answer = normalize(text);
  if (!anyLength && answer.length > QUICK_ANSWER_MAX) return null;
  if (SKIP.test(answer)) return { facts, skipped: true };

  switch (question.campo) {
    case "hace": {
      const update = (patch: Partial<PrescreenFact>): QuickAnswer => ({
        facts: { ...facts, factores: facts.factores.map((fact) => (fact.tipo === question.tipo ? { ...fact, ...patch } : fact)) },
        skipped: false,
      });
      if (ONGOING_TYPES.includes(question.tipo) && ONGOING.test(answer)) return update({ actual: true, hace: null });
      const hace = parseDuration(answer);
      return hace ? update({ actual: false, hace }) : null;
    }
    case "edad": {
      const edad = parseNumber(answer, 0, 120);
      return edad == null ? null : { facts: { ...facts, edad: Math.trunc(edad) }, skipped: false };
    }
    case "peso": {
      const pesoKg = parseNumber(answer, 20, 300);
      return pesoKg == null ? null : { facts: { ...facts, pesoKg }, skipped: false };
    }
    case "otros":
      return !anyLength && NOTHING_ELSE.test(answer) ? { facts, skipped: false } : null;
  }
}

/* ---------- Combinar lo nuevo con lo que ya se sabía ---------- */

const MAX_FACTORS = 12;

/**
 * Suma lo que trajo un mensaje nuevo. Un factor repetido se reemplaza solo si el nuevo dice
 * cuándo fue o que sigue: "me tatué" después de "me tatué hace 3 meses" no borra la fecha.
 */
export function mergeFacts(current: PrescreenFacts, incoming: PrescreenFacts): PrescreenFacts {
  const factores = [...current.factores];
  for (const fact of incoming.factores) {
    const index = factores.findIndex((existing) => existing.tipo === fact.tipo);
    if (index < 0) factores.push(fact);
    else if (fact.actual || fact.hace) factores[index] = { ...fact, detalle: fact.detalle ?? factores[index].detalle };
  }
  return {
    edad: incoming.edad ?? current.edad,
    pesoKg: incoming.pesoKg ?? current.pesoKg,
    factores: factores.slice(0, MAX_FACTORS),
  };
}

const describeFact = (fact: PrescreenFact) => {
  const label = PRESCREEN_FACTORS[fact.tipo].label.toLowerCase();
  if (!isDeferType(fact.tipo)) return label;
  return `${label}, ${fact.actual ? "ahora" : fact.hace ? describeAgo(fact.hace) : "sin fecha"}`;
};

/** "Anoté: tatuaje, hace 4 meses; 70 kg." Lo nuevo o cambiado respecto de antes. */
export function describeChanges(before: PrescreenFacts, after: PrescreenFacts): string | null {
  const changes: string[] = [];
  if (after.edad != null && after.edad !== before.edad) changes.push(`${after.edad} años`);
  if (after.pesoKg != null && after.pesoKg !== before.pesoKg) {
    changes.push(`${after.pesoKg} kg${after.pesoKg < MIN_WEIGHT_KG ? " (el mínimo para donar es 50)" : ""}`);
  }
  for (const fact of after.factores) {
    const previous = before.factores.find((existing) => existing.tipo === fact.tipo);
    if (!previous || previous.actual !== fact.actual || JSON.stringify(previous.hace) !== JSON.stringify(fact.hace)) {
      changes.push(describeFact(fact));
    }
  }
  return changes.length > 0 ? `Anoté: ${changes.join("; ")}.` : null;
}
