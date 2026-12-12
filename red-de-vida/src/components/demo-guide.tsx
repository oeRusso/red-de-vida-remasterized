import { CircleCheck, Circle } from "lucide-react";
import Link from "next/link";
import { DEMO_INITIAL_DONATIONS, DEMO_TTL_HOURS } from "@/domain/demo";
import { cn } from "./ui";

/**
 * Guía de la cuenta demo. Cada paso se marca solo, a partir de los datos: no hay estado
 * en el cliente que se pierda al recargar.
 */
export function DemoGuide({ donations, hasPending }: { donations: number; hasPending: boolean }) {
  const simulated = donations > DEMO_INITIAL_DONATIONS;
  const steps = [
    { done: hasPending || simulated, text: "Agenda una cita en cualquier sede", href: "/agendar", action: "Agendar" },
    { done: simulated, text: "Simula que asististe y mira cómo se desbloquea la medalla 3", href: "#mi-cita", action: "Ir a mi cita" },
    { done: false, text: "Pasa al panel de administración y confirma citas de donantes ficticios", href: "/admin", action: "Ir al panel" },
  ];

  return (
    <section aria-labelledby="guia-demo" className="mb-6 rounded-3xl border border-info/20 bg-info-soft p-5 sm:p-6">
      <h2 id="guia-demo" className="text-xl text-ink">
        Estás en una cuenta de demostración
      </h2>
      <p className="mt-1 text-sm text-muted">
        Es solo tuya y se borra sola a las {DEMO_TTL_HOURS} h. Ya trae {DEMO_INITIAL_DONATIONS} donaciones, puntos y medallas
        para que veas cómo funciona todo. Prueba esto:
      </p>
      <ol className="mt-4 grid gap-2">
        {steps.map((step, index) => (
          <li key={step.text} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface px-4 py-3">
            <span className="flex items-center gap-3">
              {step.done ? (
                <CircleCheck aria-hidden className="size-5 shrink-0 text-success" />
              ) : (
                <Circle aria-hidden className="size-5 shrink-0 text-muted" />
              )}
              <span className={cn("text-sm", step.done && "text-muted line-through")}>
                <span className="sr-only">{step.done ? "Hecho: " : `Paso ${index + 1}: `}</span>
                {step.text}
              </span>
            </span>
            {!step.done && (
              <Link href={step.href} className="inline-flex min-h-11 items-center rounded-full px-3 text-sm font-semibold text-brand hover:bg-blush-soft">
                {step.action}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
