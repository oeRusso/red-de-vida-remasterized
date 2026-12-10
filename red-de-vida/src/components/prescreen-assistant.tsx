"use client";

import { CalendarCheck, CircleAlert, CircleCheck, Clock, Cpu, Plus, Sparkles, Stethoscope, X } from "lucide-react";
import Link from "next/link";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  describeAgo,
  evaluatePrescreen,
  FACTOR_TYPES,
  type FactorType,
  PRESCREEN_FACTORS,
  PRESCREEN_TEXT_MAX,
  type PrescreenFact,
  type PrescreenFacts,
  type PrescreenProfile,
  type PrescreenResult,
  TIME_UNITS,
  type TimeUnit,
  UNIT_LABELS,
} from "@/domain/prescreen";
import { api, errorMessage } from "@/lib/api";
import { formatLongDate } from "@/lib/format";
import { EligibilityCheck } from "./eligibility-check";
import { Alert, Button, buttonClass, cn, inputClass } from "./ui";

type Response = {
  facts: PrescreenFacts;
  engine: "ia" | "basico";
  model: string | null;
  today: string;
  profile: PrescreenProfile | null;
  result: PrescreenResult;
};

const EXAMPLES = [
  "Tengo 34 años, peso 70 kg y me hice un tatuaje hace 4 meses.",
  "La semana pasada me sacaron una muela y ahora estoy tomando amoxicilina.",
  "Di a luz hace 8 meses y me vacuné contra la gripe hace 10 días.",
];

/** Cuándo avisar que sigue trabajando: el modelo corre sin GPU y puede tardar. */
const SLOW_AFTER_S = 6;

const VERDICT = {
  apto: { icon: CircleCheck, tone: "bg-success-soft text-success border-success/20", title: () => "Por lo que cuentas, puedes donar" },
  apto_desde: {
    icon: CalendarCheck,
    tone: "bg-info-soft text-info border-info/20",
    title: (desde?: string) => (desde ? `Podrás donar desde el ${formatLongDate(desde)}` : "Podrás donar más adelante"),
  },
  consultar: { icon: Stethoscope, tone: "bg-blush-soft text-brand-deep border-blush", title: () => "Conviene consultarlo en la sede" },
  no_apto: { icon: CircleAlert, tone: "bg-blush-soft text-brand-deep border-blush", title: () => "Por ahora no puedes donar" },
} as const;

const needsTime = (type: FactorType) => PRESCREEN_FACTORS[type].rule.kind === "diferir";

function FactChip({ fact, onChange, onRemove }: { fact: PrescreenFact; onChange: (fact: PrescreenFact) => void; onRemove: () => void }) {
  const id = useId();
  const label = PRESCREEN_FACTORS[fact.tipo].label;
  const when = fact.actual ? "ahora" : fact.hace ? describeAgo(fact.hace) : "sin fecha";

  return (
    <li className="rounded-2xl border border-line bg-canvas p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-semibold">
          {label}
          {fact.detalle && <span className="font-normal text-muted"> · {fact.detalle}</span>}
        </p>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Quitar ${label}`}
          className="-m-1 grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-blush-soft hover:text-brand"
        >
          <X aria-hidden className="size-4" />
        </button>
      </div>
      {needsTime(fact.tipo) && (
        <fieldset className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <legend className="sr-only">Cuándo: {when}</legend>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={fact.actual}
              onChange={(event) => onChange({ ...fact, actual: event.target.checked, hace: event.target.checked ? null : fact.hace })}
              className="size-4 accent-brand"
            />
            Sigue ahora
          </label>
          {!fact.actual && (
            <span className="flex items-center gap-1.5">
              <span aria-hidden>hace</span>
              <label htmlFor={`${id}-n`} className="sr-only">
                Cantidad
              </label>
              <input
                id={`${id}-n`}
                type="number"
                min={0}
                max={100}
                inputMode="numeric"
                value={fact.hace?.cantidad ?? ""}
                placeholder="?"
                onChange={(event) => {
                  const cantidad = event.target.value === "" ? null : Math.max(0, Math.min(100, Math.trunc(Number(event.target.value))));
                  onChange({ ...fact, hace: cantidad === null ? null : { cantidad, unidad: fact.hace?.unidad ?? "meses" } });
                }}
                className={cn(inputClass(false), "!min-h-9 w-16 !px-2 !py-1")}
              />
              <label htmlFor={`${id}-u`} className="sr-only">
                Unidad
              </label>
              <select
                id={`${id}-u`}
                value={fact.hace?.unidad ?? "meses"}
                onChange={(event) => onChange({ ...fact, hace: { cantidad: fact.hace?.cantidad ?? 1, unidad: event.target.value as TimeUnit } })}
                className={cn(inputClass(false), "!min-h-9 w-auto !px-2 !py-1")}
              >
                {TIME_UNITS.map((unit) => (
                  <option key={unit} value={unit}>
                    {UNIT_LABELS[unit][1]}
                  </option>
                ))}
              </select>
            </span>
          )}
        </fieldset>
      )}
    </li>
  );
}

function Verdict({ result, signedIn }: { result: PrescreenResult; signedIn: boolean }) {
  const verdict = VERDICT[result.estado];
  const canBook = result.estado === "apto" || result.estado === "apto_desde";
  return (
    <div className={cn("rounded-2xl border p-4", verdict.tone)}>
      <p className="flex items-center gap-2 font-display text-lg font-semibold">
        <verdict.icon aria-hidden className="size-5 shrink-0" />
        {verdict.title(result.desde)}
      </p>
      {result.motivos.length > 0 && (
        <ul className="mt-2 grid gap-1 text-sm text-ink">
          {result.motivos.map((reason) => (
            <li key={reason.texto} className="flex gap-2">
              <span aria-hidden>·</span>
              <span>
                {reason.texto}
                {reason.desde && <> Desde el {formatLongDate(reason.desde)}.</>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canBook && (
        <Link href={signedIn ? "/agendar" : "/registro"} className={buttonClass("primary", "mt-3", "sm")}>
          {signedIn ? (result.estado === "apto" ? "Agendar mi cita" : "Ver fechas disponibles") : "Crear mi cuenta para agendar"}
        </Link>
      )}
    </div>
  );
}

function TextAnalyzer() {
  const textId = useId();
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [response, setResponse] = useState<Response | null>(null);
  const [facts, setFacts] = useState<PrescreenFacts | null>(null);
  const [adding, setAdding] = useState<FactorType>("fiebre_infeccion");
  const abort = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (state !== "busy") return;
    const timer = setInterval(() => setElapsed((seconds) => seconds + 1), 1000);
    return () => clearInterval(timer);
  }, [state]);

  useEffect(() => () => abort.current?.abort(), []);

  // El veredicto se recalcula aquí al editar: la decisión es de las reglas, no del modelo.
  const result = useMemo(
    () => (facts && response ? evaluatePrescreen(facts, response.today, response.profile) : null),
    [facts, response],
  );

  async function analyze(value = text) {
    if (value.trim().length < 3) {
      setError("Cuéntanos un poco más para poder analizarlo.");
      setState("error");
      return;
    }
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setState("busy");
    setElapsed(0);
    setError("");
    try {
      const data = await Promise.race([
        api<Response>("/api/ai/prescreen", { method: "POST", body: { text: value } }),
        new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new DOMException("cancelado", "AbortError")))),
      ]);
      setResponse(data);
      setFacts(data.facts);
      setState("done");
      requestAnimationFrame(() => resultRef.current?.focus());
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") {
        setState("idle");
        return;
      }
      setError(errorMessage(caught));
      setState("error");
    }
  }

  const updateFact = (index: number, fact: PrescreenFact) =>
    setFacts((current) => current && { ...current, factores: current.factores.map((item, i) => (i === index ? fact : item)) });
  const removeFact = (index: number) =>
    setFacts((current) => current && { ...current, factores: current.factores.filter((_, i) => i !== index) });

  const busy = state === "busy";
  const available = FACTOR_TYPES.filter((type) => !facts?.factores.some((fact) => fact.tipo === type));

  return (
    <div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void analyze();
        }}
      >
        <label htmlFor={textId} className="font-semibold">
          Cuéntanos tu situación con tus palabras
        </label>
        <p id={`${textId}-hint`} className="mt-1 text-sm text-muted">
          Tatuajes, medicamentos, operaciones, viajes, embarazo… La IA ordena lo que cuentas y unas reglas fijas calculan si puedes
          donar. No guardamos el texto.
        </p>
        <textarea
          id={textId}
          value={text}
          maxLength={PRESCREEN_TEXT_MAX}
          rows={4}
          aria-describedby={`${textId}-hint ${textId}-count`}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) void analyze();
          }}
          placeholder="Por ejemplo: me hice un piercing hace 3 meses y estoy tomando ibuprofeno."
          className={cn(inputClass(false), "mt-3 resize-y")}
        />
        <p id={`${textId}-count`} className="mt-1 text-right text-xs text-muted">
          {text.length}/{PRESCREEN_TEXT_MAX}
        </p>
        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Ejemplos para probar">
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              disabled={busy}
              onClick={() => {
                setText(example);
                void analyze(example);
              }}
              className="min-h-9 rounded-full border border-line px-3 py-1 text-left text-xs transition-colors hover:border-brand disabled:opacity-50"
            >
              {example}
            </button>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={busy} aria-busy={busy}>
            <Sparkles aria-hidden className="size-4" />
            {busy ? "Analizando…" : "Analizar"}
          </Button>
          {busy && (
            <Button variant="ghost" onClick={() => abort.current?.abort()}>
              Cancelar
            </Button>
          )}
        </div>
      </form>

      <div aria-live="polite" className="mt-4">
        {busy && (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Clock aria-hidden className="size-4 animate-pulse" />
            {elapsed < SLOW_AFTER_S
              ? "Leyendo lo que contaste…"
              : `Sigue analizando (${elapsed} s). El modelo corre en nuestro propio servidor, sin GPU: puede tardar hasta medio minuto.`}
          </p>
        )}
        {state === "error" && <Alert tone="error">{error}</Alert>}
      </div>

      {state === "done" && facts && result && response && (
        <div ref={resultRef} tabIndex={-1} className="mt-2 grid gap-4 outline-none animate-rise">
          <section aria-labelledby={`${textId}-entendi`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 id={`${textId}-entendi`} className="font-semibold">
                Esto entendí
              </h4>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-canvas px-2.5 py-1 text-xs text-muted">
                <Cpu aria-hidden className="size-3.5" />
                {response.engine === "ia" ? `IA local (${response.model})` : "Análisis básico: la IA no estaba disponible"}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted">Si algo no es así, corrígelo o quítalo: el resultado se actualiza solo.</p>
            {(facts.edad != null || facts.pesoKg != null) && (
              <p className="mt-2 text-sm">
                {facts.edad != null && <>Edad: {facts.edad} años. </>}
                {facts.pesoKg != null && <>Peso: {facts.pesoKg} kg.</>}
              </p>
            )}
            {facts.factores.length === 0 ? (
              <p className="mt-2 text-sm text-muted">No encontré nada que impida donar.</p>
            ) : (
              <ul className="mt-2 grid gap-2">
                {facts.factores.map((fact, index) => (
                  <FactChip key={`${fact.tipo}-${index}`} fact={fact} onChange={(next) => updateFact(index, next)} onRemove={() => removeFact(index)} />
                ))}
              </ul>
            )}
            {available.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <label htmlFor={`${textId}-add`} className="sr-only">
                  Agregar algo que no entendí
                </label>
                <select
                  id={`${textId}-add`}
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
          </section>
          <div aria-live="polite">
            <Verdict result={result} signedIn={Boolean(response.profile)} />
          </div>
          {response.profile && <p className="text-xs text-muted">También se tuvo en cuenta tu perfil: edad, última donación y enfermedades registradas.</p>}
        </div>
      )}
    </div>
  );
}

const TABS = [
  { id: "ia", label: "Con tus palabras", badge: "IA" },
  { id: "cuestionario", label: "Cuestionario rápido" },
] as const;

/**
 * "¿Puedo donar?": texto libre analizado por IA o el cuestionario de siempre. Pestañas
 * accesibles: flechas para moverse, solo la activa en el orden de tabulación.
 */
export function PrescreenAssistant() {
  const base = useId();
  const [active, setActive] = useState<(typeof TABS)[number]["id"]>("ia");
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = TABS.findIndex((tab) => tab.id === active);
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const target = (next + TABS.length) % TABS.length;
    setActive(TABS[target].id);
    tabs.current[target]?.focus();
  }

  return (
    <div className="rounded-3xl border border-line bg-surface p-6 shadow-lift sm:p-8">
      <div role="tablist" aria-label="Forma de comprobarlo" onKeyDown={onKeyDown} className="mb-6 flex gap-1 rounded-full bg-canvas p-1">
        {TABS.map((tab, index) => (
          <button
            key={tab.id}
            ref={(element) => {
              tabs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`${base}-${tab.id}-tab`}
            aria-selected={active === tab.id}
            aria-controls={`${base}-${tab.id}-panel`}
            tabIndex={active === tab.id ? 0 : -1}
            onClick={() => setActive(tab.id)}
            className={cn(
              "flex min-h-10 flex-1 items-center justify-center gap-2 rounded-full px-3 text-sm font-semibold transition-colors",
              active === tab.id ? "bg-surface text-brand-deep shadow-sm" : "text-muted hover:text-ink",
            )}
          >
            {tab.label}
            {"badge" in tab && <span className="rounded-full bg-brand px-1.5 py-0.5 text-[10px] leading-none text-white">{tab.badge}</span>}
          </button>
        ))}
      </div>
      {TABS.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${base}-${tab.id}-panel`}
          aria-labelledby={`${base}-${tab.id}-tab`}
          hidden={active !== tab.id}
          tabIndex={0}
          className="outline-none"
        >
          {tab.id === "ia" ? <TextAnalyzer /> : <EligibilityCheck embedded />}
        </div>
      ))}
      <p className="mt-5 text-xs text-muted">Es una guía orientativa: la decisión la toma el equipo de salud en la entrevista de la sede.</p>
    </div>
  );
}
