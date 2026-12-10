/*
 * Cuentas de demostración. Cada visitante que entra por /demo recibe su propio donante
 * ficticio, con este dominio de email, que se borra a las 24 h. El dominio es la marca:
 * el esquema no tiene un campo para esto y no se agregan campos.
 */
export const DEMO_EMAIL_DOMAIN = "demo.reddevida.test";
export const DEMO_EMAIL_PREFIX = "visitante-";
export const DEMO_TTL_HOURS = 24;

/** Meses atrás de cada donación con que nace la cuenta. Los saltos respetan los 4 meses de las mujeres. */
export const DEMO_DONATION_MONTHS_AGO = [27, 22, 17, 13, 9, 5] as const;
/** 6 donaciones = 180 puntos: nivel 2, medallas 1 y 2, y a una donación de la 3. */
export const DEMO_INITIAL_DONATIONS = DEMO_DONATION_MONTHS_AGO.length;

/** Prefijo anclado: así la búsqueda por email usa el índice único. */
export const DEMO_EMAIL_PATTERN = new RegExp(`^${DEMO_EMAIL_PREFIX}[a-f0-9]+@${DEMO_EMAIL_DOMAIN.replaceAll(".", "\\.")}$`);

export const isDemoEmail = (email: string) => email.toLowerCase().endsWith(`@${DEMO_EMAIL_DOMAIN}`);

/** Cuentas del seed y de la demo: todas inventadas, se pueden mostrar sin enmascarar. */
export const isFictionalEmail = (email: string) => /@([a-z0-9-]+\.)*reddevida\.test$/i.test(email);

/** `maria.perez@gmail.com` → `m***@g***.com`. Para el panel de solo lectura. */
export function maskEmail(email: string) {
  const [user, domain] = email.split("@");
  if (!user || !domain) return "***";
  const dot = domain.lastIndexOf(".");
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : "";
  return `${user[0]}***@${host[0]}***${tld}`;
}

/** Nombre y apellido reducido a la inicial: `Ana Paz` → `Ana P.`. */
export const maskName = (firstName: string, lastName: string) => `${firstName} ${lastName.trim().charAt(0)}.`;
