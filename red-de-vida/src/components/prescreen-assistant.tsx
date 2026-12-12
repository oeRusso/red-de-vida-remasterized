"use client";

import { type KeyboardEvent, useId, useRef, useState } from "react";
import { EligibilityCheck } from "./eligibility-check";
import { PrescreenChat } from "./prescreen-chat";
import { cn } from "./ui";

const TABS = [
  { id: "ia", label: "Chat", badge: "IA" },
  { id: "cuestionario", label: "Cuestionario rápido" },
] as const;

/**
 * "¿Puedo donar?": un chat con la IA local o el cuestionario de siempre. Pestañas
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
          {tab.id === "ia" ? <PrescreenChat /> : <EligibilityCheck embedded />}
        </div>
      ))}
      <p className="mt-5 text-xs text-muted">Es una guía orientativa: la decisión la toma el equipo de salud en la entrevista de la sede.</p>
    </div>
  );
}
