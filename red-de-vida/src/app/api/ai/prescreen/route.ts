import { z } from "zod";
import { evaluatePrescreen, PRESCREEN_TEXT_MAX } from "@/domain/prescreen";
import { todayKey } from "@/domain/rules";
import { DomainError } from "@/server/errors";
import { handler, ok, readJson } from "@/server/http";
import { clientIp, takeToken } from "@/server/rate-limit";
import { aiModelLabel, extractPrescreenFacts, prescreenProfile } from "@/server/services/prescreen";
import { getSession } from "@/server/session";

const bodySchema = z.object({
  text: z.string().trim().min(3, "Cuéntanos un poco más").max(PRESCREEN_TEXT_MAX, `Máximo ${PRESCREEN_TEXT_MAX} caracteres`),
});

const REQUESTS_PER_MINUTE = 6;

/*
 * Público: se usa desde la landing. El texto es información de salud: no se guarda ni se
 * escribe en logs. Con sesión, el perfil del propio usuario completa la evaluación.
 */
export const POST = handler(async (request) => {
  if (!takeToken("prescreen", clientIp(request), REQUESTS_PER_MINUTE, 60_000)) {
    throw new DomainError(429, "Hiciste muchas consultas seguidas. Espera un minuto y vuelve a intentarlo.");
  }
  const { text } = bodySchema.parse(await readJson(request));
  const session = await getSession();
  const [{ facts, engine }, profile] = await Promise.all([
    extractPrescreenFacts(text),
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
