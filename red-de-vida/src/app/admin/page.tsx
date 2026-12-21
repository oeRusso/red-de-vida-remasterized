import { CalendarClock, ClipboardList, Eye, Hourglass } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { CandidatesList, ModelCard, RiskBadge, StockTable } from "@/components/admin-analytics";
import { CancelAppointmentButton, ConfirmAppointmentButton, ReadOnlyActions } from "@/components/appointment-actions";
import { CountUp } from "@/components/motion/count-up";
import { PageTransition, SuspenseReveal } from "@/components/motion/transitions";
import { StockSummary } from "@/components/stock-summary";
import { Alert, Card, cn, PageHeading, PageSkeleton, Skeleton } from "@/components/ui";
import { HORIZON_DAYS } from "@/domain/ml/stock";
import { toDateKey, todayKey } from "@/domain/rules";
import { formatTime, formatWeekday } from "@/lib/format";
import { getPendingAppointments, requireAdminUser } from "@/server/dal";
import { attendanceRisks, stockAnalysis } from "@/server/services/analytics";

export const metadata: Metadata = { title: "Administración", robots: { index: false } };

const VIEWS = [
  { id: "citas", label: "Citas", title: "Citas pendientes", description: "Confirma la cita cuando el donante haya donado: ahí se registra la donación y se otorgan los puntos." },
  { id: "reservas", label: "Reservas", title: "Reservas por grupo", description: `Cuánta sangre habrá en ${HORIZON_DAYS} días, contando las citas agendadas, y a quién convocar para los grupos que faltan.` },
  { id: "riesgo", label: "Riesgo de ausencia", title: "Riesgo de ausencia", description: "Qué citas tienen más chances de no concretarse, para recordarle al donante o reservar un lugar extra." },
] as const;

type View = (typeof VIEWS)[number]["id"];
type SearchParams = Promise<{ vista?: string }>;

const viewOf = (value?: string): View => VIEWS.find((view) => view.id === value)?.id ?? "citas";

function DemoBanner() {
  return (
    <Alert tone="info" className="mb-6">
      <p className="flex items-center gap-2 font-semibold">
        <Eye aria-hidden className="size-4" />
        Modo demostración: eres administrador
      </p>
      <p className="mt-1">
        Confirma o cancela citas de los donantes ficticios y mira cómo cambian sus puntos, la agenda y las reservas. Si aparece
        alguna persona real, sus datos están ocultos y su cita bloqueada. Cada día llegan reservas nuevas.
      </p>
    </Alert>
  );
}

/** Navegación entre vistas: enlaces (cada vista tiene su URL), no pestañas de JavaScript. */
function ViewNav({ active }: { active: View }) {
  return (
    <nav aria-label="Vistas del panel" className="mb-6 flex gap-1 overflow-x-auto rounded-full bg-surface p-1 shadow-card">
      {VIEWS.map((view) => (
        <Link
          key={view.id}
          href={view.id === "citas" ? "/admin" : `/admin?vista=${view.id}`}
          aria-current={active === view.id ? "page" : undefined}
          className={cn(
            "flex min-h-11 flex-1 items-center justify-center rounded-full px-4 text-sm font-semibold whitespace-nowrap transition-colors",
            active === view.id ? "bg-blush-soft text-brand-deep" : "text-muted hover:text-ink",
          )}
        >
          {view.label}
        </Link>
      ))}
    </nav>
  );
}

async function AppointmentsView({ demoMode }: { demoMode: boolean }) {
  const [appointments, { byId: risks }] = await Promise.all([getPendingAppointments({ demoMode }), attendanceRisks()]);
  const today = todayKey();

  const byDay = new Map<string, typeof appointments>();
  for (const appointment of appointments) {
    const day = toDateKey(new Date(appointment.date));
    byDay.set(day, [...(byDay.get(day) ?? []), appointment]);
  }

  const summary = [
    { icon: ClipboardList, label: "Pendientes", value: appointments.length },
    { icon: CalendarClock, label: "Para hoy", value: byDay.get(today)?.length ?? 0 },
    { icon: Hourglass, label: "Por confirmar de días anteriores", value: [...byDay.keys()].filter((day) => day < today).reduce((total, day) => total + (byDay.get(day)?.length ?? 0), 0) },
  ];

  return (
    <>
      <dl className="mb-8 grid gap-4 sm:grid-cols-3">
        {summary.map(({ icon: Icon, label, value }) => (
          <div key={label} className="flex items-center gap-4 rounded-3xl border border-line bg-surface p-5 shadow-card">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-blush-soft text-brand">
              <Icon aria-hidden />
            </span>
            <div>
              <dd className="font-display text-3xl leading-none font-semibold">
                <CountUp value={value} />
              </dd>
              <dt className="mt-1 text-sm text-muted">{label}</dt>
            </div>
          </div>
        ))}
      </dl>

      {appointments.length === 0 ? (
        <Card>
          <p className="text-center text-muted">No hay citas pendientes.</p>
        </Card>
      ) : (
        <div className="grid gap-8">
          {[...byDay.entries()].map(([day, items]) => (
            <section key={day}>
              <h2 className="mb-3 text-xl first-letter:uppercase">{day === today ? "Hoy" : formatWeekday(day)}</h2>
              <ul className="grid gap-3">
                {items.map((appointment) => (
                  <li key={appointment.id}>
                    <Card className="flex flex-col gap-4 !p-5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-center gap-4">
                        <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-blush-soft font-display text-lg font-semibold text-brand-deep">
                          {appointment.bloodType}
                        </span>
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-2 font-bold">
                            {appointment.donorName}
                            {risks.get(appointment.id) && <RiskBadge risk={risks.get(appointment.id)!} />}
                          </p>
                          <p className="truncate text-sm text-muted">{appointment.donorEmail}</p>
                          <p className="mt-1 text-sm">
                            {formatTime(appointment.date)} h · {appointment.institutionName}
                          </p>
                          {appointment.notes && <p className="mt-1 text-sm text-muted">Nota: {appointment.notes}</p>}
                        </div>
                      </div>
                      {appointment.locked ? (
                        <ReadOnlyActions />
                      ) : (
                        <div className="flex shrink-0 gap-2">
                          <ConfirmAppointmentButton id={appointment.id} donor={appointment.donorName} />
                          <CancelAppointmentButton id={appointment.id} compact />
                        </div>
                      )}
                    </Card>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

async function StockView({ demoMode }: { demoMode: boolean }) {
  const analysis = await stockAnalysis({ demoMode });
  const short = analysis.rows.filter((row) => row.status !== "ok").sort((a, b) => a.projectedCoverageDays - b.projectedCoverageDays);
  return (
    <div className="grid grid-cols-1 gap-6">
      <Card>
        <h2 className="text-xl">Cobertura por grupo</h2>
        <p className="mt-1 mb-4 text-sm text-muted">
          Inventario simulado con las donaciones registradas: se usa primero lo más viejo y vence a los 42 días. La demanda sale del
          ritmo de donación de la red, repartido por grupo.
        </p>
        <StockTable rows={analysis.rows} />
      </Card>
      <Card>
        <h2 className="text-xl">A quién convocar</h2>
        {short.length === 0 ? (
          <p className="mt-2 text-sm text-muted">Ningún grupo queda corto en las próximas dos semanas.</p>
        ) : (
          <>
            <p className="mt-1 mb-4 text-sm text-muted">
              Donantes que ya pueden volver a donar, sin cita ni enfermedades registradas: primero los del mismo grupo y después los
              compatibles, ordenados por cuánto cumplen con sus citas{demoMode && ". En la demo solo aparecen donantes ficticios"}.
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              {short.map((row) => (
                <CandidatesList key={row.bloodType} bloodType={row.bloodType} candidates={analysis.candidates[row.bloodType] ?? []} />
              ))}
            </div>
          </>
        )}
        <div className="mt-6 border-t border-line pt-5">
          <StockSummary />
        </div>
      </Card>
    </div>
  );
}

async function RiskView({ demoMode }: { demoMode: boolean }) {
  const [appointments, { model, byId }] = await Promise.all([getPendingAppointments({ demoMode }), attendanceRisks()]);
  const ranked = appointments
    .flatMap((appointment) => {
      const risk = byId.get(appointment.id);
      return risk ? [{ appointment, risk }] : [];
    })
    .sort((a, b) => b.risk.risk - a.risk.risk);
  const top = ranked.slice(0, 12);
  const expected = ranked.reduce((sum, item) => sum + (1 - item.risk.risk), 0);

  return (
    <div className="grid gap-6">
      <ModelCard model={model} />
      <Card>
        <h2 className="text-xl">Citas con más riesgo</h2>
        <p className="mt-1 text-sm text-muted">
          De {ranked.length} citas pendientes se esperan unas {Math.round(expected)} donaciones. Estas son las que conviene recordar
          por teléfono o cubrir con un turno extra.
        </p>
        {top.length === 0 ? (
          <p className="mt-4 text-sm text-muted">No hay citas pendientes.</p>
        ) : (
          <ol className="mt-4 grid gap-2">
            {top.map(({ appointment, risk }) => (
              <li key={appointment.id} className="flex flex-col gap-2 rounded-2xl border border-line p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-semibold">
                    {appointment.donorName} <span className="font-normal text-muted">· {appointment.bloodType}</span>
                  </p>
                  <p className="text-sm text-muted first-letter:uppercase">
                    {formatWeekday(appointment.date)}, {formatTime(appointment.date)} h · {appointment.institutionName}
                  </p>
                  {risk.reasons.length > 0 && <p className="mt-1 text-xs text-muted">Por qué: {risk.reasons.join(" · ")}</p>}
                </div>
                <RiskBadge risk={risk} />
              </li>
            ))}
          </ol>
        )}
      </Card>
    </div>
  );
}

async function Content({ searchParams }: { searchParams: SearchParams }) {
  const [{ demoMode }, { vista }] = await Promise.all([requireAdminUser(), searchParams]);
  const view = viewOf(vista);
  return (
    <>
      {demoMode && <DemoBanner />}
      <ViewNav active={view} />
      {view === "citas" && <AppointmentsView demoMode={demoMode} />}
      {view === "reservas" && <StockView demoMode={demoMode} />}
      {view === "riesgo" && <RiskView demoMode={demoMode} />}
    </>
  );
}

export default function AdminPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <PageTransition>
      <div className="mx-auto w-full max-w-5xl px-4 py-10">
        <PageHeading title="Administración" description="Citas, reservas de sangre y riesgo de ausencia de toda la red." />
        <SuspenseReveal fallback={<div className="grid gap-6"><Skeleton className="h-14" /><PageSkeleton /></div>}>
          <Content searchParams={searchParams} />
        </SuspenseReveal>
      </div>
    </PageTransition>
  );
}
