import { ArrowRight } from "lucide-react";
import { cn } from "./ui";

/**
 * Un `<a>` común y no un `<Link>`: /demo crea una cuenta, y el prefetch de Next la
 * crearía con solo pasar el puntero o mostrar el enlace.
 */
export function DemoLink({ className }: { className?: string }) {
  return (
    <a
      href="/demo"
      className={cn("inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-brand underline-offset-4 hover:underline", className)}
    >
      Probar la demo sin registrarte
      <ArrowRight aria-hidden className="size-4" />
    </a>
  );
}
