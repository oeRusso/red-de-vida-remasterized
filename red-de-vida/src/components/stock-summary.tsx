"use client";

import { Check, Copy, Cpu, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { Alert, Button } from "./ui";

type Summary = { resumen: string; invitacion: string; engine: "ia" | "basico"; model: string | null };

/**
 * Resumen e invitación a pedido: el modelo tarda, así que nunca se pide al cargar la
 * página. No se envía nada: el mensaje se copia y se manda por el canal que se use.
 */
export function StockSummary() {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (state !== "busy") return;
    const timer = setInterval(() => setElapsed((seconds) => seconds + 1), 1000);
    return () => clearInterval(timer);
  }, [state]);

  async function generate() {
    setState("busy");
    setElapsed(0);
    setCopied(false);
    try {
      setSummary(await api<Summary>("/api/ai/stock-summary", { method: "POST" }));
      setState("done");
    } catch (caught) {
      setError(errorMessage(caught));
      setState("error");
    }
  }

  async function copy() {
    if (!summary) return;
    try {
      await navigator.clipboard.writeText(summary.invitacion);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={generate} disabled={state === "busy"} aria-busy={state === "busy"}>
          <Sparkles aria-hidden className="size-4" />
          {state === "busy" ? "Generando…" : summary ? "Generar de nuevo" : "Generar resumen e invitación"}
        </Button>
        <p className="text-xs text-muted">El modelo recibe solo números por grupo: ningún nombre ni email.</p>
      </div>
      <div aria-live="polite">
        {state === "busy" && (
          <p className="text-sm text-muted">
            {elapsed < 6 ? "Leyendo las reservas…" : `Sigue redactando (${elapsed} s). El modelo corre sin GPU en nuestro servidor.`}
          </p>
        )}
        {state === "error" && <Alert tone="error">{error}</Alert>}
        {state === "done" && summary && (
          <div className="grid gap-3 animate-rise">
            <p className="inline-flex items-center gap-1.5 text-xs text-muted">
              <Cpu aria-hidden className="size-3.5" />
              {summary.engine === "ia" ? `Redactado por IA local (${summary.model})` : "Plantilla: la IA no estaba disponible"}
            </p>
            <div className="rounded-2xl bg-canvas p-4">
              <h4 className="text-sm font-semibold">Resumen para el equipo</h4>
              <p className="mt-1 text-sm">{summary.resumen}</p>
            </div>
            <div className="rounded-2xl bg-canvas p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">Invitación sugerida</h4>
                <Button size="sm" variant="secondary" onClick={copy}>
                  {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
                  {copied ? "Copiada" : "Copiar"}
                </Button>
              </div>
              <p className="mt-1 text-sm whitespace-pre-line">{summary.invitacion}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
