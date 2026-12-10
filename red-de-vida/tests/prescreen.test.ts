import { describe, expect, it } from "vitest";
import {
  evaluatePrescreen,
  extractHeuristic,
  occurredOn,
  type PrescreenFacts,
  prescreenFactsSchema,
  reconcileFacts,
} from "@/domain/prescreen";

const TODAY = "2026-12-10";
const facts = (input: unknown): PrescreenFacts => prescreenFactsSchema.parse(input);

describe("reglas de pre-donación", () => {
  it("sin factores, apto", () => {
    expect(evaluatePrescreen(facts({ factores: [] }), TODAY).estado).toBe("apto");
  });

  it("tatuaje hace 4 meses: apto desde 12 meses después", () => {
    const result = evaluatePrescreen(facts({ factores: [{ tipo: "tatuaje_piercing", hace: { cantidad: 4, unidad: "meses" } }] }), TODAY);
    expect(result).toMatchObject({ estado: "apto_desde", desde: "2027-08-10" });
  });

  it("tatuaje hace 2 años: el plazo ya pasó", () => {
    const result = evaluatePrescreen(facts({ factores: [{ tipo: "tatuaje_piercing", hace: { cantidad: 2, unidad: "anios" } }] }), TODAY);
    expect(result.estado).toBe("apto");
  });

  it("antibióticos en curso cuentan desde hoy", () => {
    const result = evaluatePrescreen(facts({ factores: [{ tipo: "antibioticos", actual: true }] }), TODAY);
    expect(result).toMatchObject({ estado: "apto_desde", desde: "2026-12-17" });
  });

  it("toma la fecha más lejana de todas las esperas", () => {
    const result = evaluatePrescreen(
      facts({
        factores: [
          { tipo: "fiebre_infeccion", hace: { cantidad: 3, unidad: "dias" } },
          { tipo: "extraccion_dental", hace: { cantidad: 1, unidad: "semanas" } },
        ],
      }),
      TODAY,
    );
    expect(result).toMatchObject({ estado: "apto_desde", desde: "2026-12-21" });
    expect(result.motivos).toHaveLength(2);
  });

  it("sin fecha, un factor con espera pide consultar", () => {
    const result = evaluatePrescreen(facts({ factores: [{ tipo: "cirugia" }] }), TODAY);
    expect(result.estado).toBe("consultar");
    expect(result.motivos[0].texto).toMatch(/cuándo fue/);
  });

  it("lo permanente gana sobre lo temporal", () => {
    const result = evaluatePrescreen(
      facts({ pesoKg: 45, factores: [{ tipo: "vacuna", hace: { cantidad: 2, unidad: "dias" } }] }),
      TODAY,
    );
    expect(result.estado).toBe("no_apto");
    expect(result.desde).toBeUndefined();
  });

  it("edad fuera de rango", () => {
    expect(evaluatePrescreen(facts({ edad: 17, factores: [] }), TODAY).estado).toBe("no_apto");
    expect(evaluatePrescreen(facts({ edad: 40, factores: [] }), TODAY).estado).toBe("apto");
  });

  it("con sesión, el perfil manda: edad, última donación y enfermedades", () => {
    const profile = { gender: "Male" as const, birthday: "1990-01-01", lastDonation: "2026-11-01T09:00:00.000Z", diseases: [] };
    const result = evaluatePrescreen(
      facts({ edad: 16, factores: [{ tipo: "donacion_reciente", hace: { cantidad: 3, unidad: "anios" } }] }),
      TODAY,
      profile,
    );
    // La edad del texto se ignora (el perfil dice 36) y la última donación sale del historial: +3 meses.
    expect(result).toMatchObject({ estado: "apto_desde", desde: "2027-02-01" });

    const sick = evaluatePrescreen(facts({ factores: [] }), TODAY, { ...profile, lastDonation: null, diseases: ["Asma"] });
    expect(sick.estado).toBe("no_apto");
  });

  it("la donación declarada usa el intervalo del género del perfil", () => {
    const profile = { gender: "Female" as const, birthday: "1990-01-01", lastDonation: null, diseases: [] };
    const result = evaluatePrescreen(facts({ factores: [{ tipo: "donacion_reciente", hace: { cantidad: 1, unidad: "meses" } }] }), TODAY, profile);
    expect(result).toMatchObject({ estado: "apto_desde", desde: "2027-03-10" });
  });

  it("resta meses sin desbordar", () => {
    expect(occurredOn({ cantidad: 3, unidad: "meses" }, "2026-05-31")).toBe("2026-02-28");
  });

  it("el esquema rechaza tipos inventados", () => {
    expect(prescreenFactsSchema.safeParse({ factores: [{ tipo: "otro" }] }).success).toBe(false);
  });
});

describe("extractor por palabras clave", () => {
  it.each([
    ["Me hice un tatuaje hace 4 meses", "tatuaje_piercing", { cantidad: 4, unidad: "meses" }, false],
    ["me sacaron una muela la semana pasada", "extraccion_dental", { cantidad: 1, unidad: "semanas" }, false],
    ["estoy tomando antibióticos", "antibioticos", null, true],
    ["tuve fiebre hace dos días", "fiebre_infeccion", { cantidad: 2, unidad: "dias" }, false],
    ["me operaron de apendicitis hace un año", "cirugia", { cantidad: 1, unidad: "anios" }, false],
    ["di a luz hace 8 meses", "parto", { cantidad: 8, unidad: "meses" }, false],
  ])("%s", (text, tipo, hace, actual) => {
    const [fact] = extractHeuristic(text).factores;
    expect(fact).toMatchObject({ tipo, hace, actual });
  });

  it("varias cosas en una frase, con edad y peso", () => {
    const result = extractHeuristic("Tengo 34 años, peso 72 kg, me hice un piercing hace 3 meses y tomo ibuprofeno");
    expect(result.edad).toBe(34);
    expect(result.pesoKg).toBe(72);
    expect(result.factores.map((fact) => fact.tipo)).toEqual(["tatuaje_piercing", "medicamento"]);
  });

  it("respeta las negaciones", () => {
    expect(extractHeuristic("Nunca me hice tatuajes y no tomo antibióticos").factores).toEqual([]);
  });

  it("'hace 10 años' no es la edad", () => {
    expect(extractHeuristic("me operaron hace 10 años").edad).toBeNull();
  });
});

describe("control de la salida del modelo", () => {
  it("corrige el tipo cuando el detalle dice otra cosa", () => {
    const fixed = reconcileFacts(facts({ factores: [{ tipo: "antibioticos", actual: true, detalle: "ibuprofeno" }] }));
    expect(fixed.factores[0].tipo).toBe("medicamento");
  });

  it("respeta el tipo si el detalle coincide o no dice nada útil", () => {
    const kept = reconcileFacts(
      facts({
        factores: [
          { tipo: "antibioticos", actual: true, detalle: "amoxicilina" },
          { tipo: "parto", hace: { cantidad: 2, unidad: "meses" }, detalle: "embarazo" },
          { tipo: "vacuna", detalle: "la de la gripe" },
        ],
      }),
    );
    expect(kept.factores.map((fact) => fact.tipo)).toEqual(["antibioticos", "parto", "vacuna"]);
  });

  it("descarta repetidos", () => {
    const fixed = reconcileFacts(facts({ factores: [{ tipo: "vacuna" }, { tipo: "vacuna" }] }));
    expect(fixed.factores).toHaveLength(1);
  });
});
