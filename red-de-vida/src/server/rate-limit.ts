import "server-only";

/*
 * Límite por ventana fija, en memoria. Alcanza porque producción corre una sola instancia
 * de `web`; con varias, cada una llevaría su propia cuenta.
 */
type Window = { count: number; resetAt: number };

const buckets = new Map<string, Map<string, Window>>();

/** Devuelve true si la petición entra en el límite y la cuenta. */
export function takeToken(bucket: string, key: string, limit: number, windowMs: number, now = Date.now()) {
  let windows = buckets.get(bucket);
  if (!windows) buckets.set(bucket, (windows = new Map()));

  // Limpieza perezosa: sin esto el mapa crecería con cada IP que pasó alguna vez.
  if (windows.size > 5_000) {
    for (const [id, window] of windows) if (window.resetAt <= now) windows.delete(id);
  }

  const current = windows.get(key);
  if (!current || current.resetAt <= now) {
    windows.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (current.count >= limit) return false;
  current.count += 1;
  return true;
}

/** Detrás del túnel de Cloudflare la IP real llega en CF-Connecting-IP. */
export function clientIp(request: Request) {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "local"
  );
}

export function resetRateLimits() {
  buckets.clear();
}
