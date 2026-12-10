import type { MetadataRoute } from "next";

/* /demo crea una cuenta por visita: los rastreadores no deben seguirlo. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/demo", "/api/", "/auth/", "/admin"] },
  };
}
