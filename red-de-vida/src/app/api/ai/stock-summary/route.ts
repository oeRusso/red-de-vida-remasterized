import { z } from "zod";
import { STATUS_LABELS, stockSummaryTemplate, TREND_LABELS } from "@/domain/ml/stock";
import { AiUnavailableError, aiConfig, chatJson } from "@/server/ai/ollama";
import { DomainError } from "@/server/errors";
import { handler, ok } from "@/server/http";
import { clientIp, takeToken } from "@/server/rate-limit";
import { stockAnalysis } from "@/server/services/analytics";
import { isDemoUser } from "@/server/services/demo";
import { requireSession } from "@/server/session";

const outputSchema = z.object({
  resumen: z.string().trim().min(20).max(700),
  invitacion: z.string().trim().min(20).max(600),
});

const OUTPUT_JSON_SCHEMA = {
  type: "object",
  properties: { resumen: { type: "string" }, invitacion: { type: "string" } },
  required: ["resumen", "invitacion"],
};

const SYSTEM_PROMPT = `Eres el asistente de un banco de sangre ficticio, Red de Vida. Recibes números agregados de reservas de glóbulos rojos por grupo sanguíneo.
Devuelve JSON con:
- "resumen": 2 o 3 frases para el equipo, en español rioplatense neutro, sobre qué grupos van a faltar en dos semanas y qué hacer. Usa solo los números recibidos; no inventes otros.
- "invitacion": un mensaje breve y cálido para invitar a donar a personas de los grupos que faltan. Debe empezar con "Hola, {nombre}:" (deja {nombre} tal cual), no prometer nada que no esté en los datos y no superar 60 palabras.`;

/*
 * Resumen e invitación a pedido del panel. El modelo recibe solo números agregados:
 * ningún nombre ni email sale del servidor. Si no responde, se usa una plantilla.
 */
export const POST = handler(async (request) => {
  const session = await requireSession();
  const demoMode = !session.isAdmin;
  if (demoMode && !(await isDemoUser(session.userId))) throw new DomainError(403, "No tienes permisos para esta acción.");
  if (!takeToken("stock-summary", clientIp(request), 4, 60_000)) {
    throw new DomainError(429, "Generaste varios resúmenes seguidos. Espera un minuto.");
  }

  const { rows } = await stockAnalysis({ demoMode });
  const data = rows.map((row) => ({
    grupo: row.bloodType,
    estado: STATUS_LABELS[row.status],
    cobertura_hoy_dias: row.coverageDays,
    cobertura_en_14_dias: row.projectedCoverageDays,
    donaciones_esperadas_de_citas: row.expectedIncoming,
    tendencia: TREND_LABELS[row.trend],
  }));

  try {
    const result = await chatJson(outputSchema, OUTPUT_JSON_SCHEMA, [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: JSON.stringify(data) },
    ], { maxTokens: 400 });
    if (!result.invitacion.includes("{nombre}")) throw new AiUnavailableError("La invitación no trae el marcador {nombre}.");
    return ok({ ...result, engine: "ia", model: aiConfig().model });
  } catch (error) {
    if (!(error instanceof AiUnavailableError)) throw error;
    return ok({ ...stockSummaryTemplate(rows), engine: "basico", model: null });
  }
});
