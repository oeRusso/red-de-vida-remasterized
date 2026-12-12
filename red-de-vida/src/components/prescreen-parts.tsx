"use client";

import { CalendarCheck, CircleAlert, CircleCheck, Stethoscope, X } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import {
  describeAgo,
  type FactorType,
  PRESCREEN_FACTORS,
  type PrescreenFact,
  type PrescreenFacts,
  type PrescreenProfile,
  type PrescreenResult,
  TIME_UNITS,
  type TimeUnit,
  UNIT_LABELS,
} from "@/domain/prescreen";
import { formatLongDate } from "@/lib/format";
import { buttonClass, cn, inputClass } from "./ui";

/** Respuesta de POST /api/ai/prescreen. */
export type PrescreenResponse = {
  facts: PrescreenFacts;
  engine: "ia" | "basico";
  model: string | null;
  today: string;
  profile: PrescreenProfile | null;
  result: PrescreenResult;
};

export const VERDICT = {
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

export function FactChip({ fact, onChange, onRemove }: { fact: PrescreenFact; onChange: (fact: PrescreenFact) => void; onRemove: () => void }) {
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

export function Verdict({ result, signedIn }: { result: PrescreenResult; signedIn: boolean }) {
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
