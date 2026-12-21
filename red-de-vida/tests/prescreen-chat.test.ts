import { describe, expect, it } from "vitest";
import { extractHeuristic, type PrescreenFacts, type PrescreenProfile, parseDuration, prescreenFactsSchema } from "@/domain/prescreen";
import {
  describeChanges,
  mergeFacts,
  nextQuestion,
  QUESTION_KEYS,
  type QuestionKey,
  questionByKey,
  quickAnswer,
} from "@/domain/prescreen-chat";

const TODAY = "2026-12-10";
const facts = (input: unknown): PrescreenFacts => prescreenFactsSchema.parse(input);
const asked = (...keys: QuestionKey[]) => new Set<QuestionKey>(keys);
const profile: PrescreenProfile = { gender: "Female", birthday: "1990-05-01T00:00:00.000Z", lastDonation: null, diseases: [] };

describe("qué preguntar", () => {
  it("primero la fecha que falta, después edad, peso y algo más", () => {
    const current = facts({ factores: [{ tipo: "tatuaje_piercing" }] });
    const order: QuestionKey[] = [];
    let question = nextQuestion(current, TODAY, null, asked());
    while (question) {
      order.push(question.key);
      question = nextQuestion(current, TODAY, null, asked(...order));
    }
    expect(order).toEqual(["hace:tatuaje_piercing", "edad", "peso", "otros"]);
  });

  it("no pregunta lo que ya sabe", () => {
    const current = facts({ edad: 30, pesoKg: 70, factores: [{ tipo: "vacuna", hace: { cantidad: 3, unidad: "dias" } }] });
    expect(nextQuestion(current, TODAY, null, asked())?.key).toBe("otros");
  });

  it("los factores sin plazo (consultar) no piden fecha", () => {
    const current = facts({ edad: 30, pesoKg: 70, factores: [{ tipo: "medicamento" }] });
    expect(nextQuestion(current, TODAY, null, asked())?.key).toBe("otros");
  });

  it("con perfil no pregunta la edad, ni la última donación si está en el historial", () => {
    const current = facts({ factores: [{ tipo: "donacion_reciente" }] });
    const withHistory = { ...profile, lastDonation: "2026-10-01T00:00:00.000Z" };
    expect(nextQuestion(current, TODAY, withHistory, asked())?.key).toBe("peso");
  });

  it("si ya no puede donar, no pregunta más", () => {
    expect(nextQuestion(facts({ factores: [{ tipo: "embarazo", actual: true }] }), TODAY, null, asked())).toBeNull();
    expect(nextQuestion(facts({ pesoKg: 45, factores: [] }), TODAY, null, asked())).toBeNull();
  });

  it("cada pregunta se hace una sola vez, aunque no se haya respondido", () => {
    const current = facts({ factores: [{ tipo: "cirugia" }] });
    expect(nextQuestion(current, TODAY, profile, asked("hace:cirugia", "peso", "otros"))).toBeNull();
  });

  it("todas las claves tienen pregunta", () => {
    for (const key of QUESTION_KEYS) expect(questionByKey(key).texto.length).toBeGreaterThan(10);
  });
});

describe("respuestas cortas", () => {
  const tattoo = facts({ factores: [{ tipo: "tatuaje_piercing" }] });
  const when = questionByKey("hace:tatuaje_piercing");

  it.each([
    ["3 meses", { cantidad: 3, unidad: "meses" }],
    ["hace un año", { cantidad: 1, unidad: "anios" }],
    ["la semana pasada", { cantidad: 1, unidad: "semanas" }],
    ["unos 4 meses", { cantidad: 4, unidad: "meses" }],
    ["ayer", { cantidad: 1, unidad: "dias" }],
  ])("«%s» completa la fecha", (text, hace) => {
    expect(quickAnswer(when, text, tattoo)?.facts.factores[0]).toMatchObject({ actual: false, hace });
  });

  it("«sigue» solo vale donde tiene sentido", () => {
    const fever = facts({ factores: [{ tipo: "fiebre_infeccion" }] });
    expect(quickAnswer(questionByKey("hace:fiebre_infeccion"), "todavía sí", fever)?.facts.factores[0].actual).toBe(true);
    expect(quickAnswer(when, "sigue", tattoo)).toBeNull();
  });

  it.each(["no sé", "No me acuerdo", "prefiero no decirlo"])("«%s» se salta la pregunta sin cambiar nada", (text) => {
    expect(quickAnswer(when, text, tattoo)).toEqual({ facts: tattoo, skipped: true });
  });

  it("edad y peso", () => {
    expect(quickAnswer(questionByKey("edad"), "tengo 34", tattoo)?.facts.edad).toBe(34);
    expect(quickAnswer(questionByKey("peso"), "unos 62,5 kg", tattoo)?.facts.pesoKg).toBe(62.5);
    expect(quickAnswer(questionByKey("peso"), "mucho", tattoo)).toBeNull();
    expect(quickAnswer(questionByKey("edad"), "999", tattoo)).toBeNull();
  });

  it.each(["no", "Nada más", "no, nada más", "no gracias", "eso es todo"])("«%s» cierra el «algo más»", (text) => {
    expect(quickAnswer(questionByKey("otros"), text, tattoo)).toEqual({ facts: tattoo, skipped: false });
  });

  it("lo que no entiende o es largo va al modelo", () => {
    expect(quickAnswer(questionByKey("otros"), "me vacuné", tattoo)).toBeNull();
    expect(quickAnswer(when, "fue en marzo", tattoo)).toBeNull();
    expect(quickAnswer(when, "hace 3 meses, y además estoy tomando amoxicilina", tattoo)).toBeNull();
  });

  it("con anyLength rescata la fecha de un mensaje largo", () => {
    const result = quickAnswer(when, "hace 3 meses, y además estoy tomando amoxicilina", tattoo, { anyLength: true });
    expect(result?.facts.factores[0].hace).toEqual({ cantidad: 3, unidad: "meses" });
  });
});

describe("combinar y resumir", () => {
  it("suma factores nuevos y no borra una fecha conocida", () => {
    const before = facts({ edad: 30, factores: [{ tipo: "tatuaje_piercing", hace: { cantidad: 3, unidad: "meses" } }] });
    const merged = mergeFacts(before, facts({ pesoKg: 70, factores: [{ tipo: "tatuaje_piercing" }, { tipo: "vacuna", actual: true }] }));
    expect(merged.edad).toBe(30);
    expect(merged.pesoKg).toBe(70);
    expect(merged.factores).toHaveLength(2);
    expect(merged.factores[0].hace).toEqual({ cantidad: 3, unidad: "meses" });
  });

  it("una fecha nueva reemplaza la anterior", () => {
    const before = facts({ factores: [{ tipo: "cirugia", hace: { cantidad: 1, unidad: "anios" }, detalle: "apéndice" }] });
    const merged = mergeFacts(before, facts({ factores: [{ tipo: "cirugia", hace: { cantidad: 2, unidad: "meses" } }] }));
    expect(merged.factores[0]).toMatchObject({ hace: { cantidad: 2, unidad: "meses" }, detalle: "apéndice" });
  });

  it("describe solo lo nuevo", () => {
    const before = facts({ factores: [{ tipo: "tatuaje_piercing" }] });
    const after = facts({ pesoKg: 70, factores: [{ tipo: "tatuaje_piercing", hace: { cantidad: 4, unidad: "meses" } }] });
    expect(describeChanges(before, after)).toBe("Anoté: 70 kg; tatuaje, piercing o maquillaje permanente, hace 4 meses.");
    expect(describeChanges(after, after)).toBeNull();
  });
});

describe("respaldo por palabras clave", () => {
  it("«me vacuné contra la gripe» es una vacuna, no una gripe", () => {
    expect(extractHeuristic("me vacuné contra la gripe hace 10 días").factores).toEqual([
      expect.objectContaining({ tipo: "vacuna", hace: { cantidad: 10, unidad: "dias" } }),
    ]);
  });
});

describe("duraciones sueltas", () => {
  it("entiende «hace más de un año» de forma conservadora", () => {
    expect(parseDuration("hace más de un año")).toEqual({ cantidad: 1, unidad: "anios" });
  });
  it("no inventa una fecha", () => {
    expect(parseDuration("hace bastante")).toBeNull();
  });
});
