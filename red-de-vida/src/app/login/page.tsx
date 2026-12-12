import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/auth-forms";
import { AuthShell } from "@/components/auth-shell";
import { DemoLink } from "@/components/demo-link";
import { SuspenseReveal } from "@/components/motion/transitions";
import { Alert, Skeleton } from "@/components/ui";
import { getOptionalUser } from "@/server/dal";

export const metadata: Metadata = { title: "Iniciar sesión" };

type SearchParams = Promise<{ next?: string; registrado?: string; demo?: string }>;

/** Motivos con que /demo vuelve al login en vez de abrir la cuenta. */
const DEMO_ERRORS: Record<string, string> = {
  limite: "Ya abriste varias cuentas demo en la última hora. Vuelve a intentarlo más tarde o regístrate.",
  lleno: "Hay muchas cuentas demo abiertas en este momento. Vuelve a intentarlo en un rato.",
  off: "La demo no está habilitada en este servidor.",
  error: "No pudimos preparar la cuenta demo. Inténtalo de nuevo en unos segundos.",
};

/** Solo rutas internas: `next` viene de la URL y no debe poder sacar al usuario del sitio. */
const safeNext = (next?: string) => (next?.startsWith("/") && !next.startsWith("//") ? next : "/premios");

async function Content({ searchParams }: { searchParams: SearchParams }) {
  if (await getOptionalUser()) redirect("/premios");
  const { next, registrado, demo } = await searchParams;
  return (
    <>
      {demo && (
        <Alert tone="error" className="mb-4">
          {DEMO_ERRORS[demo] ?? DEMO_ERRORS.error}
        </Alert>
      )}
      {registrado && (
        <Alert tone="success" className="mb-4">
          Registro exitoso. Ya puedes iniciar sesión.
        </Alert>
      )}
      <LoginForm next={safeNext(next)} />
      {demo !== "off" && (
        <div className="mt-6 rounded-2xl border border-line bg-canvas p-4 text-center">
          <p className="text-sm text-muted">¿Solo quieres conocer la app?</p>
          <DemoLink className="mt-1 justify-center" />
        </div>
      )}
    </>
  );
}

export default function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <AuthShell title="Iniciar sesión" subtitle="Te damos la bienvenida de nuevo a Red de Vida.">
      <SuspenseReveal fallback={<Skeleton className="h-64" />}>
        <Content searchParams={searchParams} />
      </SuspenseReveal>
    </AuthShell>
  );
}
