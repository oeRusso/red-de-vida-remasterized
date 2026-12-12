"use client";

import { Clock, Cpu, Plus, RotateCcw, SendHorizontal } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  evaluatePrescreen,
  FACTOR_TYPES,
  type FactorType,
  PRESCREEN_FACTORS,
  PRESCREEN_TEXT_MAX,
  type PrescreenFact,
  type PrescreenFacts,
  type PrescreenProfile,
} from "@/domain/prescreen";
import {
  type ChatQuestion,
  describeChanges,
  mergeFacts,
  nextQuestion,
  ONGOING_TYPES,
  type QuestionKey,
  quickAnswer,
} from "@/domain/prescreen-chat";
import { api, errorMessage } from "@/lib/api";
import { FactChip, type PrescreenResponse, VERDICT, Verdict } from "./prescreen-parts";
import { Alert, Button, cn, inputClass } from "./ui";

type Message = { id: number; from: "bot" | "user"; lines: string[] };

/** Lo que el servidor aporta una vez y se conserva: la fecha de hoy y el perfil, si hay sesión. */
type Context = { today: string; profile: PrescreenProfile | null; engine: PrescreenResponse["engine"]; model: string | null };

const GREETING: Message = {
  id: 0,
  from: "bot",
  lines: [
    "Hola. Cuéntame con tus palabras si en los últimos meses te hiciste un tatuaje, tomaste medicamentos, tuviste una operación, un embarazo o un viaje. Te hago un par de preguntas y te digo si puedes donar.",
    "No guardo lo que escribes.",
  ],
};

const EXAMPLES = [
  "Me hice un tatuaje y estoy tomando ibuprofeno.",
  "La semana pasada me sacaron una muela.",
  "Nada de eso, quiero donar por primera vez.",
];

const EMPTY: PrescreenFacts = { edad: null, pesoKg: null, factores: [] };

/** Cuándo avisar que sigue trabajando: el modelo corre sin GPU y puede tardar. */
const SLOW_AFTER_S = 6;

function quickReplies(question: ChatQuestion | null, started: boolean): string[] {
  if (!started) return EXAMPLES;
  switch (question?.campo) {
    case "hace":
      return ONGOING_TYPES.includes(question.tipo) ? ["Sigue", "No me acuerdo"] : ["No me acuerdo"];
    case "edad":
    case "peso":
      return ["Prefiero no decirlo"];
    case "otros":
      return ["Nada más"];
    default:
      return [];
  }
}

const skippedLine = (question: ChatQuestion) =>
  question.campo === "hace" ? "Está bien, lo dejo sin fecha: eso conviene consultarlo en la sede." : "Está bien, sigo sin ese dato.";

/**
 * Chat de pre-donación. La conversación se guarda como datos, no como texto: el servidor
 * recibe solo el mensaje nuevo y, si responde a una pregunta, cuál. Las respuestas cortas
 * ("3 meses", "70", "nada más") se entienden aquí, sin esperar al modelo. Las preguntas y
 * el veredicto salen de reglas fijas; la IA solo extrae datos de lo que se escribe.
 */
export function PrescreenChat({ compact = false }: { compact?: boolean }) {
  const base = useId();
  const nextId = useRef(1);
  const [messages, setMessages] = useState<Message[]>([GREETING]);
  const [facts, setFacts] = useState<PrescreenFacts | null>(null);
  const [context, setContext] = useState<Context | null>(null);
  const [question, setQuestion] = useState<ChatQuestion | null>(null);
  const [asked, setAsked] = useState<QuestionKey[]>([]);
  const [done, setDone] = useState(false);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState<FactorType>("fiebre_infeccion");
  const abort = useRef<AbortController | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setElapsed((seconds) => seconds + 1), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  useEffect(() => () => abort.current?.abort(), []);

  // Solo se desplaza la conversación, no la página.
  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [messages, busy]);

  // El veredicto se recalcula aquí al editar: la decisión es de las reglas, no del modelo.
  const result = useMemo(() => (facts && context ? evaluatePrescreen(facts, context.today, context.profile) : null), [facts, context]);

  const say = (from: Message["from"], lines: string[]) => {
    const message = { id: nextId.current++, from, lines };
    setMessages((current) => [...current, message]);
    return message.id;
  };

  /** Cierra un turno: anota lo nuevo y hace la próxima pregunta, o da el resultado. */
  function finishTurn(before: PrescreenFacts, after: PrescreenFacts, ctx: Context, skipped: boolean, closedOthers: boolean) {
    const nowAsked = question ? [...asked, question.key] : asked;
    const next = nextQuestion(after, ctx.today, ctx.profile, new Set(nowAsked));
    const lines: string[] = [];

    const changes = describeChanges(before, after);
    if (changes) lines.push(changes);
    else if (skipped && question) lines.push(skippedLine(question));
    else if (!facts) lines.push("No encontré nada que impida donar.");
    else if (!closedOthers) lines.push("No encontré datos nuevos en eso.");

    if (next) lines.push(next.texto);
    else {
      const final = evaluatePrescreen(after, ctx.today, ctx.profile);
      lines.push(`Listo. ${VERDICT[final.estado].title(final.desde)}. Abajo tienes el detalle: si algo no es así, corrígelo y el resultado se actualiza.`);
    }

    say("bot", lines);
    setFacts(after);
    setContext(ctx);
    setAsked(nowAsked);
    setQuestion(next);
    setDone(!next);
  }

  async function send(raw: string) {
    const text = raw.trim();
    if (!text || busy) return;
    setError("");
    setInput("");
    const userMessage = say("user", [text]);

    // Respuesta corta a la pregunta hecha: se resuelve aquí, sin modelo.
    if (facts && context && question) {
      const quick = quickAnswer(question, text, facts);
      if (quick) {
        finishTurn(facts, quick.facts, context, quick.skipped, question.campo === "otros" && !quick.skipped);
        return;
      }
    }

    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setElapsed(0);
    try {
      const data = await Promise.race([
        api<PrescreenResponse>("/api/ai/prescreen", { method: "POST", body: { text, ...(question && { pregunta: question.key }) } }),
        new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new DOMException("cancelado", "AbortError")))),
      ]);
      const ctx: Context = { today: context?.today ?? data.today, profile: data.profile, engine: data.engine, model: data.model };
      const before = facts ?? EMPTY;
      let after = mergeFacts(before, data.facts);
      // Si el modelo no completó lo que se preguntó, una segunda pasada sobre el mismo texto.
      if (question) {
        const rescued = quickAnswer(question, text, after, { anyLength: true });
        if (rescued && !rescued.skipped) after = rescued.facts;
      }
      finishTurn(before, after, ctx, false, false);
    } catch (caught) {
      // Se deshace el mensaje y vuelve al cuadro de texto, para reintentar sin reescribirlo.
      setMessages((current) => current.filter((message) => message.id !== userMessage));
      setInput(text);
      if (!(caught instanceof DOMException && caught.name === "AbortError")) setError(errorMessage(caught));
    } finally {
      if (abort.current === controller) abort.current = null;
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  function restart() {
    abort.current?.abort();
    setMessages([GREETING]);
    setFacts(null);
    setContext(null);
    setQuestion(null);
    setAsked([]);
    setDone(false);
    setInput("");
    setError("");
    inputRef.current?.focus();
  }

  const updateFact = (index: number, fact: PrescreenFact) =>
    setFacts((current) => current && { ...current, factores: current.factores.map((item, i) => (i === index ? fact : item)) });
  const removeFact = (index: number) =>
    setFacts((current) => current && { ...current, factores: current.factores.filter((_, i) => i !== index) });

  const available = FACTOR_TYPES.filter((type) => !facts?.factores.some((fact) => fact.tipo === type));
  const replies = quickReplies(question, Boolean(facts));

  // Lo entendido, editable. En el panel flotante va plegado, para que el chat no ocupe toda la pantalla.
  const understoodCount = facts ? facts.factores.length + (facts.edad != null ? 1 : 0) + (facts.pesoKg != null ? 1 : 0) : 0;
  const understood = facts && (
    <>
      <p className="mt-1 text-xs text-muted">Si algo no es así, corrígelo o quítalo: el resultado se actualiza solo.</p>
      {(facts.edad != null || facts.pesoKg != null) && (
        <p className="mt-2 text-sm">
          {facts.edad != null && <>Edad: {facts.edad} años. </>}
          {facts.pesoKg != null && <>Peso: {facts.pesoKg} kg.</>}
        </p>
      )}
      {facts.factores.length === 0 ? (
        <p className="mt-2 text-sm text-muted">Nada que impida donar, por ahora.</p>
      ) : (
        <ul className="mt-2 grid gap-2">
          {facts.factores.map((fact, index) => (
            <FactChip key={`${fact.tipo}-${index}`} fact={fact} onChange={(next) => updateFact(index, next)} onRemove={() => removeFact(index)} />
          ))}
        </ul>
      )}
      {available.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label htmlFor={`${base}-add`} className="sr-only">
            Agregar algo que no entendí
          </label>
          <select
            id={`${base}-add`}
            value={available.includes(adding) ? adding : available[0]}
            onChange={(event) => setAdding(event.target.value as FactorType)}
            className={cn(inputClass(false), "!min-h-9 w-auto max-w-full !py-1 text-sm")}
          >
            {available.map((type) => (
              <option key={type} value={type}>
                {PRESCREEN_FACTORS[type].label}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              const tipo = available.includes(adding) ? adding : available[0];
              setFacts({ ...facts, factores: [...facts.factores, { tipo, actual: false, hace: null, detalle: null }] });
            }}
          >
            <Plus aria-hidden className="size-4" />
            Agregar
          </Button>
        </div>
      )}
    </>
  );

  return (
    <div>
      <div
        ref={logRef}
        role="log"
        aria-live="polite"
        aria-label="Conversación"
        className={cn("flex flex-col gap-3 overflow-y-auto rounded-2xl bg-canvas p-4", compact ? "max-h-80 min-h-40" : "max-h-[26rem] min-h-48")}
      >
        {messages.map((message) => (
          <div
            key={message.id}
            className={cn(
              "grid max-w-[85%] gap-1.5 rounded-2xl px-4 py-2.5 text-sm animate-rise",
              message.from === "bot" ? "self-start rounded-bl-md border border-line bg-surface" : "self-end rounded-br-md bg-brand text-white",
            )}
          >
            <span className="sr-only">{message.from === "bot" ? "Asistente:" : "Tú:"}</span>
            {message.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        ))}
        {busy && (
          <div className="self-start rounded-2xl rounded-bl-md border border-line bg-surface px-4 py-2.5 text-sm text-muted">
            <p className="flex items-center gap-2">
              <Clock aria-hidden className="size-4 animate-pulse" />
              {elapsed < SLOW_AFTER_S ? "Leyendo lo que contaste…" : `Sigo leyendo (${elapsed} s). El modelo corre en nuestro servidor, sin GPU: puede tardar hasta medio minuto.`}
            </p>
          </div>
        )}
      </div>

      {replies.length > 0 && !busy && (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={facts ? "Respuestas rápidas" : "Ejemplos para empezar"}>
          {replies.map((reply) => (
            <button
              key={reply}
              type="button"
              onClick={() => void send(reply)}
              className="min-h-9 rounded-full border border-line px-3 py-1 text-left text-xs transition-colors hover:border-brand"
            >
              {reply}
            </button>
          ))}
        </div>
      )}

      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void send(input);
        }}
      >
        <label htmlFor={`${base}-input`} className="sr-only">
          {question ? question.texto : "Escribe tu mensaje"}
        </label>
        <textarea
          id={`${base}-input`}
          ref={inputRef}
          value={input}
          rows={2}
          maxLength={PRESCREEN_TEXT_MAX}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send(input);
            }
          }}
          placeholder={done ? "¿Te olvidaste de algo? Escríbelo y lo sumo." : "Escribe aquí. Enter envía; Mayúsculas + Enter, nueva línea."}
          className={cn(inputClass(false), "min-w-0 flex-1 resize-none")}
        />
        {busy ? (
          <Button variant="ghost" onClick={() => abort.current?.abort()}>
            Cancelar
          </Button>
        ) : (
          <Button type="submit" disabled={!input.trim()} aria-label="Enviar">
            <SendHorizontal aria-hidden className="size-4" />
          </Button>
        )}
      </form>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          <Cpu aria-hidden className="size-3.5" />
          {!context
            ? "La IA corre en nuestro servidor: lo que escribes no sale de Red de Vida."
            : context.engine === "ia"
              ? `IA local (${context.model})`
              : "Análisis básico: la IA no estaba disponible"}
        </span>
        {facts && (
          <button type="button" onClick={restart} className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-2 hover:text-brand">
            <RotateCcw aria-hidden className="size-3.5" />
            Empezar de nuevo
          </button>
        )}
      </div>

      <div aria-live="polite">{error && <Alert tone="error" className="mt-3">{error}</Alert>}</div>

      {facts && result && context && (
        <div className="mt-5 grid gap-4">
          {compact ? (
            <details className="group rounded-2xl border border-line p-3">
              <summary className="flex min-h-9 cursor-pointer items-center justify-between font-semibold">
                Esto entendí ({understoodCount})
                <span className="text-xs font-normal text-muted group-open:hidden">Ver y corregir</span>
              </summary>
              {understood}
            </details>
          ) : (
            <section aria-labelledby={`${base}-entendi`}>
              <h4 id={`${base}-entendi`} className="font-semibold">
                Esto entendí
              </h4>
              {understood}
            </section>
          )}
          <div aria-live="polite">
            {!done && <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Resultado hasta ahora</p>}
            <Verdict result={result} signedIn={Boolean(context.profile)} />
          </div>
          {context.profile && <p className="text-xs text-muted">También se tuvo en cuenta tu perfil: edad, última donación y enfermedades registradas.</p>}
        </div>
      )}
    </div>
  );
}
