import { connection } from "next/server";
import { clientIp, takeToken } from "@/server/rate-limit";
import { countActiveDemoUsers, createDemoDonor, isDemoUser, purgeExpiredDemoUsers } from "@/server/services/demo";
import { getSession, startSession } from "@/server/session";

/*
 * Entrada de un clic desde el portfolio: crea un donante de demostración para este
 * visitante, inicia su sesión y lo lleva a su panel. Es un GET porque llega desde un
 * enlace. Por eso tiene límite por IP, un tope global y `Disallow` en robots.txt.
 */

const ACCOUNTS_PER_IP_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

const enabled = () => process.env.DEMO_MODE === "true";
const maxActive = () => Number(process.env.DEMO_MAX_ACTIVE) || 300;

/** Location relativa: detrás del túnel la URL de la petición es la interna (web:3000). */
const goTo = (location: string) => new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  await connection();
  if (!enabled()) return goTo("/login?demo=off");

  const session = await getSession();
  if (session?.demo && (await isDemoUser(session.userId))) return goTo("/premios");

  try {
    if (!takeToken("demo", clientIp(request), ACCOUNTS_PER_IP_PER_HOUR, HOUR_MS)) return goTo("/login?demo=limite");
    await purgeExpiredDemoUsers();
    if ((await countActiveDemoUsers()) >= maxActive()) return goTo("/login?demo=lleno");

    const user = await createDemoDonor();
    await startSession({ userId: user.id, email: user.email, demo: true });
    return goTo("/premios?bienvenida=demo");
  } catch (error) {
    console.error("No se pudo crear la cuenta demo:", error);
    return goTo("/login?demo=error");
  }
}
