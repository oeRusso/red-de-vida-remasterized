import { jwtVerify, SignJWT } from "jose";

/* Módulo aparte de session.ts porque también lo usa src/proxy.ts. */
export const SESSION_COOKIE = "rdv_session";
export const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;
/** La cuenta demo vive 24 h: la sesión dura lo mismo, para que no haya que volver a entrar. */
export const DEMO_SESSION_MAX_AGE_SECONDS = 24 * 60 * 60;

/** `demo` es opcional: los tokens emitidos antes siguen siendo válidos. */
export type SessionClaims = { userId: string; email: string; demo?: boolean };

export const sessionMaxAge = (claims: SessionClaims) => (claims.demo ? DEMO_SESSION_MAX_AGE_SECONDS : SESSION_MAX_AGE_SECONDS);

const secret = () => {
  const value = process.env.JWT_SECRET;
  if (!value) throw new Error("Falta la variable de entorno JWT_SECRET");
  return new TextEncoder().encode(value);
};

export const signSession = (claims: SessionClaims) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${sessionMaxAge(claims)}s`)
    .sign(secret());

export async function verifySession(token: string | undefined): Promise<SessionClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] });
    return typeof payload.userId === "string" && typeof payload.email === "string"
      ? { userId: payload.userId, email: payload.email, ...(payload.demo === true && { demo: true }) }
      : null;
  } catch {
    return null;
  }
}
