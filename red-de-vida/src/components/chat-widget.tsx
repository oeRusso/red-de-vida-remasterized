"use client";

import { Headset, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { PrescreenChat } from "./prescreen-chat";
import { cn } from "./ui";

const OPEN_EVENT = "reddevida:abrir-chat";

/** Abre el chat desde cualquier botón de la página, sin compartir estado. */
export const openChat = () => window.dispatchEvent(new Event(OPEN_EVENT));

/** Donde el botón flotante taparía las acciones del formulario. */
const HIDDEN_ON = ["/admin", "/agendar", "/login", "/registro"];

/**
 * "Chatea con nosotros": botón flotante que abre el chat de pre-donación. El chat se monta
 * recién al primer click (no carga nada antes) y queda montado al cerrar, para no perder
 * la conversación. Mientras está abierto, el botón se oculta: se cierra con la X del panel
 * o con Escape, y el foco vuelve al botón. Es un diálogo no modal.
 */
export function ChatWidget() {
  const pathname = usePathname();
  const titleId = useId();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    const onOpen = () => {
      setStarted(true);
      setOpen(true);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  // Al abrir, el foco va al cuadro de texto; al cerrar, al botón, que recién vuelve a estar.
  useEffect(() => {
    if (open) panel.current?.querySelector("textarea")?.focus();
    else if (wasOpen.current) launcher.current?.focus();
    wasOpen.current = open;
  }, [open]);

  const close = () => setOpen(false);

  if (HIDDEN_ON.some((path) => pathname.startsWith(path))) return null;

  return (
    <>
      {started && (
        <div
          ref={panel}
          id={panelId}
          role="dialog"
          aria-labelledby={titleId}
          onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
            if (event.key === "Escape") close();
          }}
          className={cn(
            "fixed right-4 bottom-4 z-40 w-[min(26rem,calc(100vw-2rem))] max-h-[calc(100dvh-6rem)] flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-lift",
            open ? "flex animate-rise" : "hidden",
          )}
        >
          <div className="flex items-center gap-3 bg-brand-deep px-4 py-3 text-white">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-white/15">
              <Headset aria-hidden className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="font-display text-base font-semibold">
                Chatea con nosotros
              </h2>
              <p className="text-xs text-white/75">¿Puedes donar? Te lo decimos en un par de preguntas.</p>
            </div>
            <button
              type="button"
              onClick={close}
              aria-label="Cerrar el chat"
              className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-white/15"
            >
              <X aria-hidden className="size-5" />
            </button>
          </div>
          <div className="overflow-y-auto p-4">
            <PrescreenChat compact />
            <p className="mt-4 text-xs text-muted">Es una guía orientativa: la decisión la toma el equipo de salud en la entrevista de la sede.</p>
          </div>
        </div>
      )}

      {!open && (
        <button
          ref={launcher}
          type="button"
          aria-expanded={false}
          aria-controls={started ? panelId : undefined}
          onClick={() => {
            setStarted(true);
            setOpen(true);
          }}
          className="fixed right-4 bottom-4 z-40 flex min-h-14 items-center gap-2 rounded-full bg-brand pr-5 pl-4 font-semibold text-white shadow-lift transition-transform hover:-translate-y-0.5 focus-visible:outline-offset-4"
        >
          <Headset aria-hidden className="size-6" />
          <span>Chatea con nosotros</span>
        </button>
      )}
    </>
  );
}
