import "server-only";
import { createHash } from "node:crypto";
import {
  extractHeuristic,
  FACTOR_TYPES,
  PRESCREEN_FACTORS,
  type PrescreenFacts,
  prescreenFactsSchema,
  type PrescreenProfile,
  reconcileFacts,
  TIME_UNITS,
} from "@/domain/prescreen";
import type { ChatQuestion } from "@/domain/prescreen-chat";
import { connectDB } from "../db";
import { User } from "../models";
import { AiUnavailableError, aiConfig, aiEnabled, chatJson } from "../ai/ollama";
import { lastDonationDate } from "./appointments";

export type PrescreenEngine = "ia" | "basico";

/* Esquema que ve el modelo: plano y sin opcionales, que los modelos chicos siguen mejor. */
const LLM_SCHEMA = {
  type: "object",
  properties: {
    edad: { type: ["integer", "null"] },
    pesoKg: { type: ["number", "null"] },
    factores: {
      type: "array",
      items: {
        type: "object",
        properties: {
          tipo: { type: "string", enum: FACTOR_TYPES },
          actual: { type: "boolean" },
          hace: {
            type: ["object", "null"],
            properties: { cantidad: { type: "integer" }, unidad: { type: "string", enum: TIME_UNITS } },
            required: ["cantidad", "unidad"],
          },
          detalle: { type: ["string", "null"] },
        },
        required: ["tipo", "actual", "hace", "detalle"],
      },
    },
  },
  required: ["edad", "pesoKg", "factores"],
};

const FACTOR_GUIDE = Object.entries(PRESCREEN_FACTORS)
  .map(([type, info]) => `- ${type}: ${info.label}`)
  .join("\n");

const SYSTEM_PROMPT = `Extraes datos de lo que cuenta una persona que quiere donar sangre. No decides si puede donar.
Devuelve solo JSON con el esquema pedido.

Tipos de factor:
${FACTOR_GUIDE}

Reglas:
- Incluye solo lo que la persona dice. No inventes ni supongas.
- antibioticos es solo para antibióticos (amoxicilina, azitromicina, cefalexina). Ibuprofeno, paracetamol, aspirina y cualquier otro remedio van en medicamento.
- Si niega algo ("nunca me tatué", "no tomo nada"), no lo incluyas.
- "hace": cuánto tiempo pasó, con cantidad y unidad (dias, semanas, meses, anios). "La semana pasada" es {cantidad:1, unidad:"semanas"}; "ayer", {cantidad:1, unidad:"dias"}. Si no dice cuándo, null.
- "actual": true si sigue pasando ahora ("tengo fiebre", "estoy tomando antibióticos", "estoy embarazada").
- "detalle": dos a cuatro palabras de lo que dijo (por ejemplo, "ibuprofeno" o "viaje a Misiones"), o null.
- edad y pesoKg solo si los dice; si no, null.
- Si el mensaje responde a una pregunta, úsala para entender respuestas cortas ("3 meses", "70"), pero extrae solo lo que dice la respuesta.`;

const EXAMPLE_USER = "Tengo 29 años, me hice un tatuaje hace 5 meses y estoy tomando amoxicilina.";
const EXAMPLE_ASSISTANT = JSON.stringify({
  edad: 29,
  pesoKg: null,
  factores: [
    { tipo: "tatuaje_piercing", actual: false, hace: { cantidad: 5, unidad: "meses" }, detalle: "tatuaje" },
    { tipo: "antibioticos", actual: true, hace: null, detalle: "amoxicilina" },
  ],
});

const normalize = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Extrae los datos con el modelo local; si no está o falla, con palabras clave. El texto
 * es información de salud: no se guarda ni se escribe en logs. Solo su hash, como clave
 * de caché en memoria. En el chat llega también la pregunta que se le hizo, como contexto.
 */
export async function extractPrescreenFacts(
  text: string,
  options: { fetcher?: typeof fetch; question?: ChatQuestion } = {},
): Promise<{ facts: PrescreenFacts; engine: PrescreenEngine }> {
  const { question } = options;
  if (aiEnabled()) {
    try {
      const facts = await chatJson(
        prescreenFactsSchema,
        LLM_SCHEMA,
        [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: EXAMPLE_USER },
          { role: "assistant", content: EXAMPLE_ASSISTANT },
          { role: "user", content: question ? `Pregunta: ${question.texto}\nRespuesta: ${text}` : text },
        ],
        {
          maxTokens: 350,
          fetcher: options.fetcher,
          cacheKey: createHash("sha256")
            .update(`${question?.key ?? ""}|${normalize(text)}`)
            .digest("hex"),
        },
      );
      return { facts: reconcileFacts(facts, text, { allow: question?.campo === "hace" ? question.tipo : undefined }), engine: "ia" };
    } catch (error) {
      if (!(error instanceof AiUnavailableError)) throw error;
      console.warn(`Pre-donación sin IA: ${error.message}`);
    }
  }
  return { facts: extractHeuristic(text), engine: "basico" };
}

export const aiModelLabel = () => aiConfig().model;

/** Lo que el evaluador necesita del perfil. Solo para el dueño de la sesión. */
export async function prescreenProfile(userId: string): Promise<PrescreenProfile | null> {
  await connectDB();
  const user = await User.findById(userId).select("gender birthday diseases").lean();
  if (!user) return null;
  const last = await lastDonationDate(userId);
  return {
    gender: user.gender as PrescreenProfile["gender"],
    birthday: user.birthday.toISOString(),
    lastDonation: last?.toISOString() ?? null,
    diseases: user.diseases.map((disease) => disease.name),
  };
}
