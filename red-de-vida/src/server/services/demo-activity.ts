import "server-only";
import { todayKey } from "@/domain/rules";
import { connectDB } from "../db";
import { syncDemoPopulation } from "../demo-population";
import { confirmAppointment } from "./appointments";

/*
 * La población ficticia avanza sola: cada vez que se lee algo que la muestra, si pasó más
 * de una hora o cambió el día, se sincroniza con la simulación. Solo con DEMO_MODE.
 */
const MIN_INTERVAL_MS = 60 * 60 * 1000;
let last: { day: string; at: number } | null = null;
let running: Promise<void> | null = null;

export const demoMode = () => process.env.DEMO_MODE === "true";

export async function ensureDemoActivity() {
  if (!demoMode()) return;
  const today = todayKey();
  if (last && last.day === today && Date.now() - last.at < MIN_INTERVAL_MS) return;
  // Pedidos simultáneos esperan la misma sincronización en vez de lanzar otra.
  running ??= (async () => {
    try {
      await connectDB();
      await syncDemoPopulation({ today, confirm: (id) => confirmAppointment(id) });
      last = { day: today, at: Date.now() };
    } catch (error) {
      // La demo nunca rompe una página: se reintenta en la próxima lectura.
      console.error("No se pudo actualizar la población demo:", error);
    } finally {
      running = null;
    }
  })();
  await running;
}
