import { ArrowDownRight, ArrowRight, ArrowUpRight, CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { FEATURES, type AttendanceRisk, type RiskLevel } from "@/domain/ml/attendance";
import { HORIZON_DAYS, type StockRow, type StockStatus, STATUS_LABELS, type Trend, TREND_LABELS } from "@/domain/ml/stock";
import { formatShortDate } from "@/lib/format";
import type { InviteCandidate, ModelSummary } from "@/server/services/analytics";
import { Card, cn } from "./ui";

/*
 * Vistas de los analizadores. Server Components: llegan con los datos ya calculados y no
 * suman JavaScript al cliente. Los estados llevan siempre ícono y texto, nunca solo color.
 */

const STATUS_STYLE: Record<StockStatus, { icon: typeof CircleAlert; badge: string; bar: string }> = {
  critico: { icon: CircleAlert, badge: "bg-blush-soft text-brand-deep", bar: "bg-brand-deep" },
  bajo: { icon: TriangleAlert, badge: "bg-warning-soft text-warning", bar: "bg-warning-mark" },
  ok: { icon: CircleCheck, badge: "bg-success-soft text-success", bar: "bg-success" },
};

const TREND_ICON: Record<Trend, typeof ArrowRight> = { sube: ArrowUpRight, estable: ArrowRight, baja: ArrowDownRight };

const RISK_STYLE: Record<RiskLevel, string> = {
  alto: "bg-blush-soft text-brand-deep",
  medio: "bg-warning-soft text-warning",
  bajo: "bg-success-soft text-success",
};

export function StatusBadge({ status }: { status: StockStatus }) {
  const { icon: Icon, badge } = STATUS_STYLE[status];
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold whitespace-nowrap", badge)}>
      <Icon aria-hidden className="size-3.5" />
      {STATUS_LABELS[status]}
    </span>
  );
}

export function RiskBadge({ risk }: { risk: AttendanceRisk }) {
  return (
    <span className={cn("inline-flex items-center rounded-full px-2.5 py-1 text-xs font-bold whitespace-nowrap", RISK_STYLE[risk.level])}>
      {`Riesgo ${risk.level} · ${Math.round(risk.risk * 100)} %`}
    </span>
  );
}

const decimal = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 });
const num = (value: number) => decimal.format(value);

/** Escala de las barras: dos semanas de cobertura llenan la barra; más, se recorta. */
const BAR_MAX_DAYS = 21;

/**
 * Reservas por grupo como tabla con barras: la tabla es la vista accesible y la barra solo
 * repite el número de la misma fila. Las marcas a 3 y 7 días son los umbrales de estado.
 */
export function StockTable({ rows }: { rows: StockRow[] }) {
  const sorted = [...rows].sort((a, b) => a.projectedCoverageDays - b.projectedCoverageDays);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[40rem] text-left text-sm">
        <caption className="sr-only">Reservas estimadas de glóbulos rojos por grupo, ordenadas de menor a mayor cobertura en {HORIZON_DAYS} días</caption>
        <thead className="border-b border-line text-xs text-muted">
          <tr>
            <th scope="col" className="py-2 pr-3 font-semibold">Grupo</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">Hoy</th>
            <th scope="col" className="py-2 pr-3 text-right font-semibold">Citas esperadas</th>
            <th scope="col" className="w-2/5 py-2 pr-3 font-semibold">Cobertura en {HORIZON_DAYS} días</th>
            <th scope="col" className="py-2 pr-3 font-semibold">Estado</th>
            <th scope="col" className="py-2 font-semibold">Donaciones</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => {
            const Trend = TREND_ICON[row.trend];
            const width = Math.min(100, (row.projectedCoverageDays / BAR_MAX_DAYS) * 100);
            return (
              <tr key={row.bloodType} className="border-b border-line/60 last:border-0">
                <th scope="row" className="py-3 pr-3 font-display text-base font-semibold">
                  {row.bloodType}
                </th>
                <td className="py-3 pr-3 text-right tabular-nums">
                  {num(row.units)} u · {num(row.coverageDays)} d
                </td>
                <td className="py-3 pr-3 text-right tabular-nums">{num(row.expectedIncoming)}</td>
                <td className="py-3 pr-3">
                  <div className="flex items-center gap-3">
                    <div className="relative h-3 flex-1 rounded-full bg-canvas" aria-hidden>
                      <div className={cn("h-3 rounded-full", STATUS_STYLE[row.status].bar)} style={{ width: `${Math.max(width, 2)}%` }} />
                      {[3, 7].map((days) => (
                        <span key={days} className="absolute -inset-y-1 w-px bg-muted/50" style={{ left: `${(days / BAR_MAX_DAYS) * 100}%` }} />
                      ))}
                    </div>
                    <span className="w-20 shrink-0 text-right whitespace-nowrap tabular-nums">{num(row.projectedCoverageDays)} días</span>
                  </div>
                </td>
                <td className="py-3 pr-3">
                  <StatusBadge status={row.status} />
                </td>
                <td className="py-3 text-muted">
                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                    <Trend aria-hidden className="size-4" />
                    {TREND_LABELS[row.trend]}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-muted">
        u = unidades estimadas; d = días que alcanzan al ritmo de uso actual. Las líneas verticales marcan 3 días (crítico) y 7 (bajo).
      </p>
    </div>
  );
}

export function CandidatesList({ bloodType, candidates }: { bloodType: string; candidates: InviteCandidate[] }) {
  return (
    <section aria-labelledby={`convocar-${bloodType}`} className="rounded-2xl border border-line p-4">
      <h4 id={`convocar-${bloodType}`} className="font-semibold">
        Para {bloodType}
      </h4>
      {candidates.length === 0 ? (
        <p className="mt-2 text-sm text-muted">No hay donantes compatibles que ya puedan volver a donar.</p>
      ) : (
        <ul className="mt-2 grid gap-3">
          {candidates.map((donor) => (
            <li key={donor.id} className="grid text-sm">
              <span className="min-w-0">
                <span className="font-semibold">{donor.name}</span>{" "}
                <span className="text-muted">
                  · {donor.bloodType}
                  {donor.bloodType !== bloodType && " (compatible)"}
                </span>
              </span>
              <span className="text-xs text-muted">
                {donor.lastDonation ? `Última: ${formatShortDate(donor.lastDonation)}` : "Sin donaciones"} · cumple el {Math.round(donor.reliability * 100)} % de sus citas
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ModelCard({ model }: { model: ModelSummary }) {
  const stats = [
    { label: "Citas para aprender", value: model.samples.toLocaleString("es-AR") },
    { label: "Se concretan", value: `${Math.round(model.baseRate * 100)} %` },
    { label: "AUC en validación", value: model.auc === null ? "—" : model.auc.toFixed(2).replace(".", ",") },
  ];
  return (
    <Card>
      <h3 className="text-xl">El modelo</h3>
      <p className="mt-1 text-sm text-muted">
        {model.trained
          ? "Regresión logística entrenada con las citas ya resueltas de la red, dentro de la propia app y sin servicios externos. Se reentrena cada hora."
          : "Todavía hay pocas citas resueltas: se usan pesos iniciales razonables hasta juntar al menos 50."}
      </p>
      <dl className="mt-4 grid gap-3 sm:grid-cols-3">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-2xl bg-canvas p-3">
            <dt className="text-xs text-muted">{stat.label}</dt>
            <dd className="font-display text-2xl font-semibold">{stat.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-muted">
        El AUC mide qué tan bien ordena el modelo: 0,5 es azar y 1 es perfecto. Se calcula con un 20 % de citas que el modelo no vio.
        Una cita «no concretada» es una cancelada o una ausencia: la base no las distingue.
      </p>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer font-semibold">Qué tiene en cuenta</summary>
        <ul className="mt-2 grid gap-1 text-muted">
          {FEATURES.map((feature) => (
            <li key={feature.key}>· {feature.label}</li>
          ))}
        </ul>
      </details>
    </Card>
  );
}
