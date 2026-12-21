"use client";

import { Headset } from "lucide-react";
import { openChat } from "./chat-widget";
import { EligibilityCheck } from "./eligibility-check";
import { Button } from "./ui";

/**
 * "¿Puedo donar?": el cuestionario de siempre y, para quien prefiera contarlo con sus
 * palabras, el mismo chat del botón flotante.
 */
export function PrescreenAssistant() {
  return (
    <div className="rounded-3xl border border-line bg-surface p-6 shadow-lift sm:p-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-canvas p-4">
        <div className="flex items-center gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-brand text-white">
            <Headset aria-hidden className="size-5" />
          </span>
          <div>
            <p className="font-semibold">¿Prefieres contarlo con tus palabras?</p>
            <p className="text-sm text-muted">Nuestra IA te pregunta lo que falte y te dice si puedes donar.</p>
          </div>
        </div>
        <Button size="sm" onClick={openChat}>
          Chatea con nosotros
        </Button>
      </div>
      <EligibilityCheck embedded />
      <p className="mt-5 text-xs text-muted">Es una guía orientativa: la decisión la toma el equipo de salud en la entrevista de la sede.</p>
    </div>
  );
}
