import { describe, expect, it } from "vitest";
import {
  evaluatePrescreen,
  extractHeuristic,
  occurredOn,
  type PrescreenFacts,
  prescreenFactsSchema,
  groundFacts,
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
    const fixed = reconcileFacts(facts({ factores: [{ tipo: "antibioticos", actual: true, detalle: "ibuprofeno" }] }), "Estoy tomando ibuprofeno");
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
      "Estoy tomando amoxicilina, tuve un parto hace 2 meses y me puse la de la gripe",
    );
    expect(kept.factores.map((fact) => fact.tipo)).toEqual(["antibioticos", "parto", "vacuna"]);
  });

  it("descarta repetidos", () => {
    const fixed = reconcileFacts(facts({ factores: [{ tipo: "vacuna" }, { tipo: "vacuna" }] }), "Me vacuné");
    expect(fixed.factores).toHaveLength(1);
  });
});

/* Casos reales de llama3.2:3b, que copia el ejemplo del prompt (29 años, tatuaje hace 5
 * meses, amoxicilina) e inventa factores. */
describe("todo dato del modelo tiene que estar en el texto", () => {
  const COPIED = { tipo: "tatuaje_piercing", hace: { cantidad: 5, unidad: "meses" }, detalle: "tatuaje" };

  it("descarta lo copiado del ejemplo: edad, factores y fechas que el texto no dice", () => {
    const grounded = groundFacts(
      facts({
        edad: 29,
        factores: [COPIED, { tipo: "antibioticos", actual: true, detalle: "amoxicilina" }, { tipo: "vacuna", actual: true, hace: { cantidad: 10, unidad: "dias" }, detalle: "gripe" }],
      }),
      "sí, me vacuné contra la gripe hace 10 días",
    );
    expect(grounded.edad).toBeNull();
    expect(grounded.factores).toEqual([expect.objectContaining({ tipo: "vacuna", actual: false, hace: { cantidad: 10, unidad: "dias" } })]);
  });

  it("descarta factores inventados sin palabra clave ni detalle", () => {
    const grounded = groundFacts(
      facts({ edad: 34, pesoKg: 70, factores: [{ tipo: "tatuaje_piercing", hace: { cantidad: 4, unidad: "meses" } }, { tipo: "fiebre_infeccion" }, { tipo: "donacion_reciente" }] }),
      "Tengo 34 años, peso 70 kg y me hice un tatuaje hace 4 meses.",
    );
    expect(grounded).toMatchObject({ edad: 34, pesoKg: 70 });
    expect(grounded.factores.map((fact) => fact.tipo)).toEqual(["tatuaje_piercing"]);
  });

  it("un tatuaje sin fecha queda sin fecha, aunque el modelo copie una", () => {
    const grounded = groundFacts(facts({ factores: [COPIED] }), "Me hice un tatuaje y estoy tomando amoxicilina");
    expect(grounded.factores[0]).toMatchObject({ tipo: "tatuaje_piercing", hace: null, actual: false });
  });

  it("respeta la negación", () => {
    const grounded = groundFacts(
      facts({ factores: [{ tipo: "tatuaje_piercing", hace: { cantidad: 0, unidad: "meses" } }, { tipo: "viaje_zona_endemica", actual: true, hace: { cantidad: 1, unidad: "meses" }, detalle: "viaje a Misiones" }] }),
      "Nunca me tatué, pero viajé a Misiones el mes pasado",
    );
    expect(grounded.factores).toEqual([expect.objectContaining({ tipo: "viaje_zona_endemica", actual: false, hace: { cantidad: 1, unidad: "meses" } })]);
  });

  it("cada fecha va con su factor: no se cruzan entre frases", () => {
    const grounded = groundFacts(
      facts({ factores: [{ tipo: "parto", hace: { cantidad: 10, unidad: "dias" } }, { tipo: "vacuna", hace: { cantidad: 8, unidad: "meses" } }] }),
      "Di a luz hace 8 meses y me vacuné contra la gripe hace 10 días.",
    );
    expect(grounded.factores.map((fact) => fact.hace)).toEqual([null, null]);
  });

  it("acepta equivalencias: «el año pasado» son 12 meses; «dos semanas», 14 días", () => {
    const year = groundFacts(facts({ factores: [{ tipo: "cirugia", hace: { cantidad: 12, unidad: "meses" } }] }), "me operaron el año pasado");
    const weeks = groundFacts(facts({ factores: [{ tipo: "cirugia", hace: { cantidad: 14, unidad: "dias" } }] }), "me operaron hace dos semanas");
    expect(year.factores[0].hace).not.toBeNull();
    expect(weeks.factores[0].hace).not.toBeNull();
  });

  it("«jamás» también niega", () => {
    expect(groundFacts(facts({ factores: [{ tipo: "transfusion" }] }), "jamás recibí una transfusión").factores).toEqual([]);
  });
});
