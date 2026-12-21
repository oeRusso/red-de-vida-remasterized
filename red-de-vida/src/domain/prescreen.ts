import { z } from "zod";
import {
  addDays,
  addMonths,
  ageOn,
  DONATION_INTERVAL_MONTHS,
  type Gender,
  MAX_DONOR_AGE,
  MIN_DONOR_AGE,
  nextEligibleDate,
} from "./rules";

/*
 * Pre-donación: la persona cuenta su situación con sus palabras, un modelo de lenguaje
 * (o, si no está, `extractHeuristic`) la convierte en datos, y estas reglas fijas deciden.
 * El modelo nunca dictamina. Es orientativo: decide la entrevista en la sede.
 *
 * Los plazos son conservadores y redondos, para una demo ficticia: no son una norma.
 */

export const TIME_UNITS = ["dias", "semanas", "meses", "anios"] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

export const UNIT_LABELS: Record<TimeUnit, [singular: string, plural: string]> = {
  dias: ["día", "días"],
  semanas: ["semana", "semanas"],
  meses: ["mes", "meses"],
  anios: ["año", "años"],
};

type Rule =
  | { kind: "diferir"; days?: number; months?: number }
  | { kind: "consultar" }
  | { kind: "no_apto" };

type FactorInfo = { label: string; rule: Rule; reason: string };

/** Una sola tabla: lo que se documenta en reglas-de-negocio.md sale de aquí. */
export const PRESCREEN_FACTORS = {
  tatuaje_piercing: {
    label: "Tatuaje, piercing o maquillaje permanente",
    rule: { kind: "diferir", months: 12 },
    reason: "Después de un tatuaje o piercing se esperan 12 meses.",
  },
  embarazo: {
    label: "Embarazo en curso",
    rule: { kind: "no_apto" },
    reason: "Durante el embarazo no se dona. Podrás volver a donar 12 meses después del parto.",
  },
  parto: {
    label: "Parto, cesárea o pérdida de embarazo",
    rule: { kind: "diferir", months: 12 },
    reason: "Después de un parto, cesárea o pérdida de embarazo se esperan 12 meses.",
  },
  fiebre_infeccion: {
    label: "Fiebre, gripe o infección",
    rule: { kind: "diferir", days: 14 },
    reason: "Se esperan 14 días desde que te recuperaste de una fiebre o infección.",
  },
  antibioticos: {
    label: "Antibióticos",
    rule: { kind: "diferir", days: 7 },
    reason: "Se esperan 7 días desde la última dosis de antibióticos.",
  },
  extraccion_dental: {
    label: "Extracción o tratamiento dental",
    rule: { kind: "diferir", days: 7 },
    reason: "Después de una extracción o tratamiento de conducto se esperan 7 días.",
  },
  cirugia: {
    label: "Cirugía",
    rule: { kind: "diferir", months: 6 },
    reason: "Después de una cirugía se esperan 6 meses, según cuál haya sido.",
  },
  endoscopia: {
    label: "Endoscopía o colonoscopía",
    rule: { kind: "diferir", months: 12 },
    reason: "Después de una endoscopía se esperan 12 meses.",
  },
  transfusion: {
    label: "Transfusión recibida",
    rule: { kind: "diferir", months: 12 },
    reason: "Si recibiste una transfusión, se esperan 12 meses.",
  },
  vacuna: {
    label: "Vacuna reciente",
    rule: { kind: "diferir", days: 28 },
    reason: "Según la vacuna, la espera va de 0 a 28 días: se toma la más larga.",
  },
  viaje_zona_endemica: {
    label: "Viaje a zona con paludismo o dengue",
    rule: { kind: "consultar" },
    reason: "Algunos viajes obligan a esperar: depende del destino y la fecha.",
  },
  medicamento: {
    label: "Otro medicamento",
    rule: { kind: "consultar" },
    reason: "La mayoría de los medicamentos no impiden donar, pero algunos sí.",
  },
  enfermedad_cronica: {
    label: "Enfermedad crónica",
    rule: { kind: "consultar" },
    reason: "Algunas enfermedades crónicas permiten donar si están controladas.",
  },
  infeccion_cronica: {
    label: "Hepatitis B o C, VIH o Chagas",
    rule: { kind: "no_apto" },
    reason: "Estas infecciones impiden donar sangre.",
  },
  donacion_reciente: {
    label: "Donación de sangre",
    rule: { kind: "diferir", months: DONATION_INTERVAL_MONTHS.Female },
    reason: "Entre donaciones se esperan 3 meses (hombres) o 4 (mujeres).",
  },
} as const satisfies Record<string, FactorInfo>;

export type FactorType = keyof typeof PRESCREEN_FACTORS;
export const FACTOR_TYPES = Object.keys(PRESCREEN_FACTORS) as [FactorType, ...FactorType[]];

/** Lo que produce el extractor. Cantidad y unidad por separado: la resta de fechas se hace aquí. */
export const prescreenFactSchema = z.object({
  tipo: z.enum(FACTOR_TYPES),
  /** "Ahora": tengo fiebre, estoy tomando antibióticos, estoy embarazada. */
  actual: z.boolean().default(false),
  hace: z
    .object({ cantidad: z.number().int().min(0).max(100), unidad: z.enum(TIME_UNITS) })
    .nullish(),
  detalle: z.string().trim().max(80).nullish(),
});

export const prescreenFactsSchema = z.object({
  edad: z.number().int().min(0).max(120).nullish(),
  pesoKg: z.number().min(20).max(300).nullish(),
  factores: z.array(prescreenFactSchema).max(12).default([]),
});

export type PrescreenFact = z.output<typeof prescreenFactSchema>;
export type PrescreenFacts = z.output<typeof prescreenFactsSchema>;

export const MIN_WEIGHT_KG = 50;
export const PRESCREEN_TEXT_MAX = 600;

/** Datos del perfil, si hay sesión: lo guardado manda sobre lo que se infiera del texto. */
export type PrescreenProfile = {
  gender: Gender;
  birthday: string;
  lastDonation: string | null;
  diseases: string[];
};

export type PrescreenStatus = "apto" | "apto_desde" | "consultar" | "no_apto";

export type PrescreenReason = {
  estado: PrescreenStatus;
  texto: string;
  /** Desde cuándo deja de pesar este motivo, si es temporal. */
  desde?: string;
};

export type PrescreenResult = { estado: PrescreenStatus; desde?: string; motivos: PrescreenReason[] };

const SEVERITY: Record<PrescreenStatus, number> = { apto: 0, apto_desde: 1, consultar: 2, no_apto: 3 };

/** Fecha en que ocurrió, contando hacia atrás desde hoy. */
export function occurredOn(hace: { cantidad: number; unidad: TimeUnit }, today: string) {
  switch (hace.unidad) {
    case "dias":
      return addDays(today, -hace.cantidad);
    case "semanas":
      return addDays(today, -7 * hace.cantidad);
    case "meses":
      return addMonths(today, -hace.cantidad);
    case "anios":
      return addMonths(today, -12 * hace.cantidad);
  }
}

const deferUntil = (from: string, rule: { days?: number; months?: number }) =>
  rule.months ? addMonths(from, rule.months) : addDays(from, rule.days ?? 0);

export function describeAgo(hace: { cantidad: number; unidad: TimeUnit }) {
  const [one, many] = UNIT_LABELS[hace.unidad];
  if (hace.cantidad === 0) return "hoy";
  return `hace ${hace.cantidad} ${hace.cantidad === 1 ? one : many}`;
}

function evaluateFact(fact: PrescreenFact, today: string, gender?: Gender): PrescreenReason {
  const info: FactorInfo = PRESCREEN_FACTORS[fact.tipo];
  const rule = fact.tipo === "donacion_reciente" && gender ? { kind: "diferir" as const, months: DONATION_INTERVAL_MONTHS[gender] } : info.rule;

  if (rule.kind === "no_apto") return { estado: "no_apto", texto: info.reason };
  if (rule.kind === "consultar") return { estado: "consultar", texto: info.reason };

  // Lo que sigue pasando ahora cuenta desde hoy; sin fecha no se puede calcular.
  const from = fact.actual ? today : fact.hace ? occurredOn(fact.hace, today) : null;
  if (!from) return { estado: "consultar", texto: `${info.reason} Indica cuándo fue para calcular la fecha.` };

  const until = deferUntil(from, rule);
  if (until <= today) return { estado: "apto", texto: `${info.label}: ya pasó el plazo de espera.` };
  return { estado: "apto_desde", texto: info.reason, desde: until };
}

/**
 * Reglas fijas sobre los datos extraídos. Con sesión, el perfil guardado completa o
 * reemplaza lo inferido: edad, última donación y enfermedades declaradas.
 */
export function evaluatePrescreen(facts: PrescreenFacts, today: string, profile?: PrescreenProfile | null): PrescreenResult {
  const motivos: PrescreenReason[] = [];

  const age = profile ? ageOn(profile.birthday, today) : facts.edad;
  if (age != null && (age < MIN_DONOR_AGE || age > MAX_DONOR_AGE)) {
    motivos.push({ estado: "no_apto", texto: `Se puede donar entre los ${MIN_DONOR_AGE} y los ${MAX_DONOR_AGE} años.` });
  }
  if (facts.pesoKg != null && facts.pesoKg < MIN_WEIGHT_KG) {
    motivos.push({ estado: "no_apto", texto: `Para donar hay que pesar ${MIN_WEIGHT_KG} kg o más.` });
  }

  for (const fact of facts.factores) {
    // La última donación guardada es más fiable que lo que se recuerde.
    if (fact.tipo === "donacion_reciente" && profile?.lastDonation) continue;
    motivos.push(evaluateFact(fact, today, profile?.gender));
  }

  if (profile?.lastDonation) {
    const next = nextEligibleDate(profile.gender, profile.lastDonation);
    if (next && next > today) {
      motivos.push({ estado: "apto_desde", texto: "Según tu historial, todavía no pasó el intervalo desde tu última donación.", desde: next });
    }
  }
  if (profile && profile.diseases.length > 0) {
    motivos.push({
      estado: "no_apto",
      texto: `Tu perfil tiene enfermedades registradas (${profile.diseases.join(", ")}): mientras estén, no podrás agendar.`,
    });
  }

  const worst = motivos.reduce<PrescreenStatus>((current, reason) => (SEVERITY[reason.estado] > SEVERITY[current] ? reason.estado : current), "apto");
  const desde = motivos
    .filter((reason) => reason.estado === "apto_desde" && reason.desde)
    .map((reason) => reason.desde as string)
    .sort()
    .at(-1);

  return { estado: worst, ...(worst === "apto_desde" && desde && { desde }), motivos };
}

/* ---------- Extractor de respaldo, por palabras clave ---------- */

const NUMBER_WORDS: Record<string, number> = {
  un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, quince: 15, veinte: 20,
};

const UNIT_PATTERNS: [RegExp, TimeUnit][] = [
  [/^d[ií]as?$/, "dias"],
  [/^semanas?$/, "semanas"],
  [/^mes(es)?$/, "meses"],
  [/^a[ñn]os?$/, "anios"],
];

const KEYWORDS: [RegExp, FactorType][] = [
  [/tatu|piercing|perfor|microblading|maquillaje permanente/, "tatuaje_piercing"],
  [/parto|\bpar[ií](?![a-z])|di a luz|ces[aá]rea|aborto|perd[ií] (el|un) embarazo/, "parto"],
  [/embarazad|embarazo/, "embarazo"],
  [/antibi[oó]tic|amoxicilina|penicilina|azitromicina|cefalexina/, "antibioticos"],
  // Antes que la fiebre: "me vacuné contra la gripe" es una vacuna, no una gripe.
  [/vacun/, "vacuna"],
  [/fiebre|gripe|resfr|covid|infecci|angina|anginas|bronquitis/, "fiebre_infeccion"],
  [/muela|extracci[oó]n|dentista|odont|tratamiento de conducto|conducto/, "extraccion_dental"],
  [/endoscop|colonoscop|gastroscop/, "endoscopia"],
  [/oper(aron|aci[oó]n|é|e)|cirug|apendicitis/, "cirugia"],
  [/transfus/, "transfusion"],
  [/paludismo|malaria|dengue|zona end[eé]mica/, "viaje_zona_endemica"],
  [/hepatitis|\bvih\b|\bhiv\b|chagas|sida/, "infeccion_cronica"],
  [/diabet|hipertens|presi[oó]n alta|asma|artritis|c[aá]ncer|epilep|card[ií]ac|coraz[oó]n/, "enfermedad_cronica"],
  [/don[eé] sangre|[uú]ltima donaci[oó]n|dono sangre|don[eé] hace/, "donacion_reciente"],
  [/ibuprofeno|aspirina|paracetamol|isotretino[ií]na|roaccutan|anticoagul|medicaci[oó]n|medicamento|pastillas/, "medicamento"],
];

const NOW_PATTERN = /\b(tengo|estoy|tomo|me siento|todav[ií]a|actualmente|ahora)\b/;

type Duration = { cantidad: number; unidad: TimeUnit };

function parseAgo(clause: string): Duration | null {
  if (/\bayer\b/.test(clause)) return { cantidad: 1, unidad: "dias" };
  if (/\bhoy\b/.test(clause)) return { cantidad: 0, unidad: "dias" };
  const last = clause.match(/\b(la semana|el mes|el a[ñn]o) pasad[oa]\b/);
  if (last) return { cantidad: 1, unidad: last[1].startsWith("la") ? "semanas" : last[1].includes("mes") ? "meses" : "anios" };

  // "Hace unos 3 meses", "hace más de un año": tomar el número sin la palabra que lo acompaña
  // es conservador, porque la espera se calcula desde una fecha igual o más reciente.
  const ago = clause.match(/\bhace\s+(?:(?:unos|unas|como|m[aá]s de)\s+)?(\d{1,3}|[a-zé]+)\s+([a-zñí]+)/);
  if (!ago) return null;
  const amount = /^\d+$/.test(ago[1]) ? Number(ago[1]) : NUMBER_WORDS[ago[1]];
  const unit = UNIT_PATTERNS.find(([pattern]) => pattern.test(ago[2]))?.[1];
  return amount != null && unit ? { cantidad: Math.min(amount, 100), unidad: unit } : null;
}

/**
 * Una duración suelta, como respuesta a "¿hace cuánto fue?": "3 meses", "la semana
 * pasada", "hace un año". Null si no se entiende.
 */
export function parseDuration(text: string): Duration | null {
  const clause = text.toLowerCase().normalize("NFC").trim();
  return parseAgo(clause) ?? parseAgo(`hace ${clause}`);
}

/**
 * Respaldo cuando el modelo no responde: palabras clave por frase y "hace N meses" de la
 * misma frase. Peor que el modelo con frases complejas, pero siempre disponible y rápido.
 */
export function extractHeuristic(text: string): PrescreenFacts {
  const normalized = text.toLowerCase().normalize("NFC");
  const clauses = normalized.split(/[.;\n]|,|\by\b|\bpero\b/).map((clause) => clause.trim()).filter(Boolean);

  const factores: PrescreenFact[] = [];
  for (const clause of clauses) {
    for (const [pattern, tipo] of KEYWORDS) {
      if (!pattern.test(clause)) continue;
      // "Embarazo" dentro de una frase de parto ya lo cubre `parto`.
      if (tipo === "embarazo" && factores.some((fact) => fact.tipo === "parto")) continue;
      if (factores.some((fact) => fact.tipo === tipo)) continue;
      // "Nunca me tatué", "no tomo antibióticos": la negación antes de la palabra la anula.
      const negation = clause.search(/\b(nunca|no|sin|jam[aá]s)\b/);
      if (negation >= 0 && negation < clause.search(pattern)) continue;
      const hace = parseAgo(clause);
      factores.push({ tipo, actual: !hace && NOW_PATTERN.test(clause), hace, detalle: null });
      break;
    }
  }

  const weight = normalized.match(/\b(\d{2,3}(?:[.,]\d)?)\s*(kg|kilos?)\b/);
  const age = normalized.match(/(?<!hace\s)\b(\d{2})\s*a[ñn]os\b(?!\s*(atr[aá]s|antes))/);

  return {
    edad: age ? Number(age[1]) : null,
    pesoKg: weight ? Number(weight[1].replace(",", ".")) : null,
    factores,
  };
}

/* ---------- Control de la salida del modelo ---------- */

// Sin \b al final: no reconoce el borde después de una tilde ("jamás").
const NEGATION = /\b(nunca|no|sin|jam[aá]s)(?=$|[^a-zñáéíóú])/;
const UNIT_DAYS: Record<TimeUnit, number> = { dias: 1, semanas: 7, meses: 30, anios: 365 };

const lower = (text: string) => text.toLowerCase().normalize("NFC");
const unaccented = (text: string) => lower(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const splitClauses = (text: string) =>
  text
    .split(/[.;\n]|,|\by\b|\bpero\b/)
    .map((clause) => clause.trim())
    .filter(Boolean);

/** Las frases que nombran el factor por palabra clave, y si todas lo niegan. */
function keywordClauses(type: FactorType, clauses: string[]) {
  const patterns = KEYWORDS.filter(([, keywordType]) => keywordType === type).map(([pattern]) => pattern);
  const affirmed: string[] = [];
  let negated = false;
  for (const clause of clauses) {
    const at = Math.min(...patterns.map((pattern) => clause.search(pattern)).filter((index) => index >= 0));
    if (!Number.isFinite(at)) continue;
    const negation = clause.search(NEGATION);
    if (negation >= 0 && negation < at) negated = true;
    else affirmed.push(clause);
  }
  return { affirmed, negated: negated && affirmed.length === 0 };
}

/** Todas las duraciones que aparecen en el texto: "4 meses", "dos semanas", "ayer", "el año pasado". */
function mentionedDurations(text: string) {
  const found: { cantidad: number; unidad: TimeUnit }[] = [];
  if (/\bayer\b/.test(text)) found.push({ cantidad: 1, unidad: "dias" });
  if (/\bhoy\b/.test(text)) found.push({ cantidad: 0, unidad: "dias" });
  for (const [, which] of text.matchAll(/\b(?:la|el|de la|del) (semana|mes|a[ñn]o) pasad[oa]\b/g)) {
    found.push({ cantidad: 1, unidad: which === "semana" ? "semanas" : which === "mes" ? "meses" : "anios" });
  }
  // Con lookahead, para no consumir el número: en "hace dos semanas", "hace dos" no se come a "dos".
  for (const [, amountText, unitText] of text.matchAll(/(?=\b(\d{1,3}|[a-zé]+)\s+([a-zñí]+))/g)) {
    const amount = /^\d+$/.test(amountText) ? Number(amountText) : NUMBER_WORDS[amountText];
    const unit = UNIT_PATTERNS.find(([pattern]) => pattern.test(unitText))?.[1];
    if (amount != null && unit) found.push({ cantidad: amount, unidad: unit });
  }
  return found;
}

/** "12 meses" y "1 año" son lo mismo; se toleran las diferencias de redondeo. */
const sameDuration = (a: { cantidad: number; unidad: TimeUnit }, b: { cantidad: number; unidad: TimeUnit }) => {
  const [daysA, daysB] = [a.cantidad * UNIT_DAYS[a.unidad], b.cantidad * UNIT_DAYS[b.unidad]];
  return Math.abs(daysA - daysB) <= Math.max(1, 0.1 * Math.max(daysA, daysB));
};

const mentionsNumber = (text: string, value: number) => new RegExp(`\\b${Math.trunc(value)}\\b`).test(text);

/**
 * Cada dato del modelo tiene que estar en el texto. Un modelo chico copia valores del
 * ejemplo del prompt (la edad, "hace 5 meses") e inventa factores que nadie nombró, o
 * ignora una negación ("nunca me tatué"). Por eso:
 *   - edad y peso, solo si el número aparece;
 *   - un factor, solo si aparece su palabra clave o el detalle que citó el modelo, y no
 *     solo en frases negadas;
 *   - cuándo fue, solo si esa duración aparece en la frase del factor (o en el texto, si
 *     el factor se reconoció por el detalle); si no, queda sin fecha y se pregunta;
 *   - "sigue ahora", solo si la frase lo dice ("estoy", "tengo", "todavía").
 * `allow`: el factor sobre el que se preguntó, que la respuesta no necesita nombrar.
 */
export function groundFacts(facts: PrescreenFacts, text: string, { allow }: { allow?: FactorType } = {}): PrescreenFacts {
  const source = lower(text);
  const plain = unaccented(text);
  const clauses = splitClauses(source);

  const factores: PrescreenFact[] = [];
  for (const fact of facts.factores) {
    const { affirmed, negated } = keywordClauses(fact.tipo, clauses);
    if (negated) continue;
    const detail = fact.detalle ? unaccented(fact.detalle) : "";
    const byDetail = detail.length >= 4 && plain.includes(detail);
    if (affirmed.length === 0 && !byDetail && fact.tipo !== allow) continue;

    const scope = affirmed.length > 0 ? affirmed.join(" ; ") : source;
    const hace = fact.hace && mentionedDurations(scope).some((mentioned) => sameDuration(mentioned, fact.hace!)) ? fact.hace : null;
    factores.push({ ...fact, hace, actual: fact.actual && NOW_PATTERN.test(scope) });
  }

  return {
    edad: facts.edad != null && mentionsNumber(source, facts.edad) ? facts.edad : null,
    pesoKg: facts.pesoKg != null && mentionsNumber(source, facts.pesoKg) ? facts.pesoKg : null,
    factores,
  };
}

/**
 * Control sobre la salida del modelo. El error típico de un modelo chico es confundir
 * medicamentos ("ibuprofeno" como antibiótico): si el detalle que él mismo citó dice
 * otra cosa, manda la palabra clave. Solo entre esas dos categorías: fuera de ahí el
 * detalle suele ser ambiguo ("la de la gripe" es una vacuna). También quita repetidos y
 * descarta lo que no está en el texto (`groundFacts`).
 */
const MEDICATION_TYPES: FactorType[] = ["antibioticos", "medicamento"];

export function reconcileFacts(facts: PrescreenFacts, text: string, options: { allow?: FactorType } = {}): PrescreenFacts {
  const seen = new Set<FactorType>();
  const factores: PrescreenFact[] = [];
  for (const fact of facts.factores) {
    let tipo = fact.tipo;
    const detail = fact.detalle?.toLowerCase();
    if (detail && MEDICATION_TYPES.includes(tipo)) {
      const byKeyword = KEYWORDS.find(([pattern]) => pattern.test(detail))?.[1];
      if (byKeyword && MEDICATION_TYPES.includes(byKeyword)) tipo = byKeyword;
    }
    if (seen.has(tipo)) continue;
    seen.add(tipo);
    factores.push({ ...fact, tipo });
  }
  return groundFacts({ ...facts, factores }, text, options);
}
