import "server-only";
import type { z } from "zod";

/*
 * Cliente mínimo del Ollama que ya corre DocuMind en el VPS: no suma RAM ni servicios.
 * Sin GPU, cada respuesta tarda segundos y el modelo atiende de a una, así que:
 *   - como mucho 1 pedido en curso y MAX_WAITING en cola; si se llena, falla al instante;
 *   - corte por tiempo;
 *   - caché de respuestas en memoria.
 * Quien llama decide qué hacer si falla: la app siempre tiene un respaldo sin IA.
 */

export class AiUnavailableError extends Error {}

const MAX_WAITING = 3;
const CACHE_SIZE = 100;

export const aiConfig = () => ({
  url: process.env.OLLAMA_URL?.replace(/\/$/, "") ?? "",
  model: process.env.OLLAMA_MODEL || "llama3.2:3b",
  timeoutMs: Number(process.env.OLLAMA_TIMEOUT_MS) || 25_000,
});

export const aiEnabled = () => Boolean(aiConfig().url);

/* ---------- Cola: uno a la vez ---------- */

let running = false;
const waiting: (() => void)[] = [];

async function withSlot<T>(run: () => Promise<T>): Promise<T> {
  if (running) {
    if (waiting.length >= MAX_WAITING) throw new AiUnavailableError("La IA está ocupada.");
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  running = true;
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running = false;
  }
}

/* ---------- Caché LRU ---------- */

const cache = new Map<string, unknown>();

function remember(key: string, value: unknown) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
}

export function resetAiState() {
  cache.clear();
  waiting.length = 0;
  running = false;
}

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

type ChatOptions = {
  messages: ChatMessage[];
  /** JSON Schema de la salida: Ollama restringe la generación a ese formato. */
  format?: object;
  maxTokens?: number;
  fetcher?: typeof fetch;
};

async function chat({ messages, format, maxTokens = 300, fetcher = fetch }: ChatOptions): Promise<string> {
  const { url, model, timeoutMs } = aiConfig();
  if (!url) throw new AiUnavailableError("La IA no está configurada.");

  return withSlot(async () => {
    let response: Response;
    try {
      response = await fetcher(`${url}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages,
          stream: false,
          ...(format && { format }),
          keep_alive: "30m",
          options: { temperature: 0, num_predict: maxTokens, num_ctx: 2048 },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new AiUnavailableError("La IA no respondió a tiempo.");
    }
    if (!response.ok) throw new AiUnavailableError(`La IA respondió ${response.status}.`);
    const data = (await response.json().catch(() => null)) as { message?: { content?: string } } | null;
    const content = data?.message?.content;
    if (typeof content !== "string") throw new AiUnavailableError("Respuesta de la IA sin contenido.");
    return content;
  });
}

/**
 * Pide una salida estructurada y la valida con Zod. Si el modelo devuelve algo que no
 * cumple el esquema, se trata como IA no disponible: el llamador usa su respaldo.
 */
export async function chatJson<Schema extends z.ZodType>(
  schema: Schema,
  jsonSchema: object,
  messages: ChatMessage[],
  options: { maxTokens?: number; fetcher?: typeof fetch; cacheKey?: string } = {},
): Promise<z.output<Schema>> {
  const key = options.cacheKey && `${aiConfig().model}:${options.cacheKey}`;
  if (key && cache.has(key)) {
    const hit = cache.get(key);
    remember(key, hit);
    return hit as z.output<Schema>;
  }

  const raw = await chat({ messages, format: jsonSchema, maxTokens: options.maxTokens, fetcher: options.fetcher });
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AiUnavailableError("La IA devolvió JSON inválido.");
  }
  const result = schema.safeParse(parsed);
  if (!result.success) throw new AiUnavailableError("La IA devolvió datos fuera del esquema.");
  if (key) remember(key, result.data);
  return result.data;
}

/** Texto libre, para resúmenes. Sin caché: los datos de entrada cambian con el tiempo. */
export function chatText(messages: ChatMessage[], options: { maxTokens?: number; fetcher?: typeof fetch } = {}) {
  return chat({ messages, ...options });
}
