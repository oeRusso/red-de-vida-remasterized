import { z } from "zod";
import { evaluatePrescreen, PRESCREEN_TEXT_MAX } from "@/domain/prescreen";
import { QUESTION_KEYS, questionByKey } from "@/domain/prescreen-chat";
import { todayKey } from "@/domain/rules";
import { DomainError } from "@/server/errors";
import { handler, ok, readJson } from "@/server/http";
import { clientIp, takeToken } from "@/server/rate-limit";
import { aiModelLabel, extractPrescreenFacts, prescreenProfile } from "@/server/services/prescreen";
import { getSession } from "@/server/session";

const bodySchema = z.object({
  text: z.string().trim().min(1, "Escribe algo para continuar").max(PRESCREEN_TEXT_MAX, `Máximo ${PRESCREEN_TEXT_MAX} caracteres`),
  /** En el chat, la pregunta que responde el mensaje: solo da contexto al modelo. */
  pregunta: z.enum(QUESTION_KEYS).optional(),
});

/** El chat resuelve sin servidor las respuestas cortas: esto cuenta solo los mensajes largos. */
const REQUESTS_PER_MINUTE = 10;

/*
 * Público: se usa desde la landing. El texto es información de salud: no se guarda ni se
 * escribe en logs, y el chat no manda el historial, solo el mensaje nuevo. Con sesión, el
 * perfil del propio usuario completa la evaluación.
 */
export const POST = handler(async (request) => {
  if (!takeToken("prescreen", clientIp(request), REQUESTS_PER_MINUTE, 60_000)) {
    throw new DomainError(429, "Hiciste muchas consultas seguidas. Espera un minuto y vuelve a intentarlo.");
  }
  const { text, pregunta } = bodySchema.parse(await readJson(request));
  const session = await getSession();
  const [{ facts, engine }, profile] = await Promise.all([
    extractPrescreenFacts(text, { question: pregunta && questionByKey(pregunta) }),
    session ? prescreenProfile(session.userId) : null,
  ]);
  const today = todayKey();
  return ok({
    facts,
    engine,
    model: engine === "ia" ? aiModelLabel() : null,
    today,
    profile,
    result: evaluatePrescreen(facts, today, profile),
  });
});
