import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetAiState } from "@/server/ai/ollama";
import { questionByKey } from "@/domain/prescreen-chat";
import { extractPrescreenFacts } from "@/server/services/prescreen";

const reply = (content: string, status = 200) =>
  (async () => new Response(JSON.stringify({ message: { content } }), { status })) as unknown as typeof fetch;

const VALID = JSON.stringify({
  edad: null,
  pesoKg: null,
  factores: [{ tipo: "vacuna", actual: false, hace: { cantidad: 3, unidad: "dias" }, detalle: "antigripal" }],
});

beforeEach(() => {
  process.env.OLLAMA_URL = "http://ollama.test:11434";
  process.env.OLLAMA_TIMEOUT_MS = "200";
  resetAiState();
});

afterEach(() => {
  delete process.env.OLLAMA_URL;
  delete process.env.OLLAMA_TIMEOUT_MS;
});

describe("extracción con IA y respaldo", () => {
  it("usa la respuesta del modelo si cumple el esquema", async () => {
    const result = await extractPrescreenFacts("me vacuné hace 3 días", { fetcher: reply(VALID) });
    expect(result.engine).toBe("ia");
    expect(result.facts.factores[0]).toMatchObject({ tipo: "vacuna", detalle: "antigripal" });
  });

  it("cachea por texto: la segunda vez no llama al modelo", async () => {
    let calls = 0;
    const counting = (async () => {
      calls++;
      return new Response(JSON.stringify({ message: { content: VALID } }));
    }) as unknown as typeof fetch;
    await extractPrescreenFacts("Me vacuné hace 3 días", { fetcher: counting });
    await extractPrescreenFacts("  me vacuné   hace 3 días ", { fetcher: counting });
    expect(calls).toBe(1);
  });

  it.each([
    ["JSON inválido", reply("no es json")],
    ["fuera del esquema", reply(JSON.stringify({ factores: [{ tipo: "inventado" }] }))],
    ["error HTTP", reply("", 500)],
  ])("%s → respaldo por palabras clave", async (_name, fetcher) => {
    const result = await extractPrescreenFacts("me hice un tatuaje hace 2 meses", { fetcher });
    expect(result.engine).toBe("basico");
    expect(result.facts.factores[0].tipo).toBe("tatuaje_piercing");
  });

  it("si no responde a tiempo, respaldo", async () => {
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("abort"))))) as unknown as typeof fetch;
    const result = await extractPrescreenFacts("tengo fiebre", { fetcher: hanging });
    expect(result.engine).toBe("basico");
  });

  it("con la cola llena falla al instante, sin esperar", async () => {
    let release!: () => void;
    const slow = (() =>
      new Promise<Response>((resolve) => {
        release = () => resolve(new Response(JSON.stringify({ message: { content: VALID } })));
      })) as unknown as typeof fetch;
    process.env.OLLAMA_TIMEOUT_MS = "5000";

    const inFlight = extractPrescreenFacts("uno", { fetcher: slow });
    const queued = ["dos", "tres", "cuatro"].map((text) => extractPrescreenFacts(text, { fetcher: reply(VALID) }));
    const started = Date.now();
    const overflow = await extractPrescreenFacts("tengo fiebre", { fetcher: reply(VALID) });
    expect(overflow.engine).toBe("basico");
    expect(Date.now() - started).toBeLessThan(100);

    release();
    expect((await inFlight).engine).toBe("ia");
    expect((await Promise.all(queued)).every((result) => result.engine === "ia")).toBe(true);
  });

  it("en el chat manda la pregunta como contexto y la usa en la clave de caché", async () => {
    const prompts: string[] = [];
    const capturing = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
      prompts.push(body.messages.at(-1)!.content);
      return new Response(JSON.stringify({ message: { content: VALID } }));
    }) as unknown as typeof fetch;
    await extractPrescreenFacts("fue en marzo", { fetcher: capturing, question: questionByKey("hace:vacuna") });
    await extractPrescreenFacts("fue en marzo", { fetcher: capturing, question: questionByKey("hace:cirugia") });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toBe("Pregunta: ¿Hace cuánto te vacunaste?\nRespuesta: fue en marzo");
  });

  it("en el chat, el factor preguntado no necesita nombrarse en la respuesta", async () => {
    const answer = JSON.stringify({ edad: 29, pesoKg: null, factores: [{ tipo: "cirugia", actual: false, hace: { cantidad: 1, unidad: "anios" }, detalle: null }] });
    const result = await extractPrescreenFacts("fue el año pasado", { fetcher: reply(answer), question: questionByKey("hace:cirugia") });
    expect(result.facts).toMatchObject({ edad: null, factores: [{ tipo: "cirugia", hace: { cantidad: 1, unidad: "anios" } }] });
  });

  it("sin OLLAMA_URL no intenta llamar", async () => {
    delete process.env.OLLAMA_URL;
    const result = await extractPrescreenFacts("me tatué hace 1 año", { fetcher: reply("nunca") });
    expect(result.engine).toBe("basico");
  });
});
