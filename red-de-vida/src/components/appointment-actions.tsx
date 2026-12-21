"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { POINTS_PER_DONATION } from "@/domain/rules";
import { api } from "@/lib/api";
import { ConfirmDialog } from "./confirm-dialog";
import { Alert, Button } from "./ui";

export function CancelAppointmentButton({ id, compact }: { id: string; compact?: boolean }) {
  const router = useRouter();
  return (
    <ConfirmDialog
      title="Cancelar cita"
      description="¿Seguro que deseas cancelar esta cita? El horario quedará libre para otra persona."
      confirmLabel="Cancelar cita"
      cancelLabel="Conservar cita"
      onConfirm={async () => {
        await api(`/api/appointments/${id}/cancel`, { method: "PUT" });
        router.refresh();
      }}
      trigger={{ children: "Cancelar", variant: "danger", size: compact ? "sm" : "md" }}
    />
  );
}

export function ConfirmAppointmentButton({ id, donor }: { id: string; donor: string }) {
  const router = useRouter();
  return (
    <ConfirmDialog
      title="Confirmar donación"
      description={`Registrarás que ${donor} asistió y donó. Se creará la donación y sumará ${POINTS_PER_DONATION} puntos. Esta acción no se puede deshacer.`}
      confirmLabel="Confirmar donación"
      onConfirm={async () => {
        await api(`/api/appointments/${id}/confirm`, { method: "PUT" });
        router.refresh();
      }}
      trigger={{ children: "Confirmar", size: "sm" }}
    />
  );
}

/**
 * Panel en modo demo, cita de una persona real: los botones se ven, pero no actúan. `aria-disabled` en vez de
 * `disabled` para que sigan recibiendo foco y el lector de pantalla lea el motivo.
 */
export function ReadOnlyActions() {
  const reason = useId();
  return (
    <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
      <div className="flex gap-2">
        <Button size="sm" aria-disabled aria-describedby={reason} className="cursor-not-allowed opacity-50 hover:translate-y-0">
          Confirmar
        </Button>
        <Button size="sm" variant="danger" aria-disabled aria-describedby={reason} className="cursor-not-allowed opacity-50 hover:bg-transparent hover:text-brand-deep">
          Cancelar
        </Button>
      </div>
      <p id={reason} className="text-xs text-muted">
        Persona real: bloqueada en la demo
      </p>
    </div>
  );
}

/** Solo cuentas demo: hace de administrador que confirma, para ver sumar puntos y medallas. */
export function SimulateAttendanceButton({ id }: { id: string }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");
  const [message, setMessage] = useState("");

  async function simulate() {
    setState("busy");
    try {
      await api(`/api/demo/appointments/${id}/complete`, { method: "POST" });
      router.refresh();
    } catch (error) {
      setState("error");
      setMessage(error instanceof Error ? error.message : "No se pudo simular la asistencia.");
    }
  }

  return (
    <div className="grid gap-2">
      <Button size="sm" onClick={simulate} disabled={state === "busy"} aria-busy={state === "busy"}>
        {state === "busy" ? "Registrando donación…" : `Simular que asististe (+${POINTS_PER_DONATION} puntos)`}
      </Button>
      <p className="text-xs text-muted">Solo en la demo: hace las veces del administrador que confirma tu donación.</p>
      {state === "error" && <Alert tone="error">{message}</Alert>}
    </div>
  );
}
