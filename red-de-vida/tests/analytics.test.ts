import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AttendanceRecord, buildFeatures, riskLevel, trainAttendanceModel } from "@/domain/ml/attendance";
import { auc, predict, train } from "@/domain/ml/logistic";
import { analyzeStock, holtSlope, statusFor, stockSummaryTemplate } from "@/domain/ml/stock";
import { addDays, MEDALS, toDateKey, todayKey, toTimeKey } from "@/domain/rules";
import { connectDB } from "@/server/db";
import { bookingDay, syncDemoPopulation } from "@/server/demo-population";
import { Appointment, Award, Institution, User } from "@/server/models";
import { attendanceRisks, stockAnalysis } from "@/server/services/analytics";

const TODAY = "2026-12-10";

describe("regresión logística", () => {
  it("aprende una relación simple y la mide con AUC", () => {
    const samples = Array.from({ length: 400 }, (_, i) => {
      const x = (i % 20) / 20;
      return { x: [x, (i * 7) % 3], y: (x > 0.5 ? 1 : 0) as 0 | 1 };
    });
    const model = train(samples);
    expect(predict(model, [0.9, 1])).toBeGreaterThan(0.8);
    expect(predict(model, [0.1, 1])).toBeLessThan(0.2);
    expect(auc(samples.map((sample) => predict(model, sample.x)), samples.map((sample) => sample.y))).toBeGreaterThan(0.95);
  });

  it("AUC: azar es 0,5 y sin una de las clases no se puede medir", () => {
    expect(auc([0.5, 0.5], [1, 0])).toBe(0.5);
    expect(auc([0.2, 0.9], [1, 1])).toBeNull();
  });
});

describe("asistencia", () => {
  const record = (id: string, date: string, status: "Pending" | "Completed" | "Cancelled", donorId = "d1") => ({ id, donorId, date, bookedOn: addDays(date, -3), time: "10:00", status });

  it("el historial se cuenta solo con lo anterior a cada cita", () => {
    const features = buildFeatures([record("a", "2026-01-10", "Completed"), record("b", "2026-05-10", "Cancelled"), record("c", "2026-09-10", "Pending")]);
    expect(features.get("a")![1]).toBe(1); // primera vez
    expect(features.get("b")![1]).toBe(0);
    expect(features.get("c")![0]).toBeCloseTo(3 / 5); // (1 + 2) / (2 + 3)
  });

  it("con pocos datos usa el modelo inicial y lo dice", () => {
    const trained = trainAttendanceModel([record("a", "2026-01-10", "Completed")], TODAY);
    expect(trained.trained).toBe(false);
    expect(trained.auc).toBeNull();
  });

  it("niveles de riesgo", () => {
    expect(riskLevel(0.1)).toBe("bajo");
    expect(riskLevel(0.25)).toBe("medio");
    expect(riskLevel(0.5)).toBe("alto");
  });
});

describe("reservas", () => {
  it("sin donaciones recientes, el grupo queda crítico; con flujo constante, no", () => {
    const donations = [];
    for (let day = 0; day < 150; day++) {
      const date = addDays(TODAY, -day);
      for (let i = 0; i < 4; i++) donations.push({ date, bloodType: "O+" as const });
      donations.push({ date, bloodType: "A+" as const }, { date, bloodType: "A+" as const }, { date, bloodType: "A+" as const });
    }
    const rows = analyzeStock(donations, [], TODAY);
    const byType = Object.fromEntries(rows.map((row) => [row.bloodType, row]));
    expect(byType["O+"].status).toBe("ok");
    expect(byType["B+"].status).toBe("critico");
    expect(byType["B+"].units).toBe(0);
  });

  it("las citas esperadas suben la proyección", () => {
    const base = analyzeStock([], [], TODAY).find((row) => row.bloodType === "O-")!;
    const helped = analyzeStock([], [{ bloodType: "O-", probability: 0.9 }, { bloodType: "O-", probability: 0.8 }], TODAY).find((row) => row.bloodType === "O-")!;
    expect(helped.expectedIncoming).toBeCloseTo(1.7);
    expect(helped.projectedUnits).toBeGreaterThanOrEqual(base.projectedUnits);
  });

  it("la plantilla nombra los grupos que faltan y deja el marcador del nombre", () => {
    const rows = analyzeStock([], [], TODAY);
    const text = stockSummaryTemplate(rows);
    expect(text.resumen).toContain("O-");
    expect(text.invitacion.startsWith("Hola, {nombre}:")).toBe(true);
    expect(stockSummaryTemplate([]).resumen).toMatch(/suficientes/);
  });

  it("tendencia y umbrales", () => {
    expect(holtSlope([1, 2, 3, 4, 5, 6])).toBeGreaterThan(0);
    expect(holtSlope([6, 5, 4, 3, 2, 1])).toBeLessThan(0);
    expect([statusFor(2), statusFor(5), statusFor(10)]).toEqual(["critico", "bajo", "ok"]);
  });
});

describe("con la población de la demo", () => {
  let server: MongoMemoryServer;

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await connectDB(server.getUri("reddevida"));
    await Promise.all([User.init(), Appointment.init(), Institution.init(), Award.init()]);
    await Award.insertMany([...MEDALS]);
    await Institution.insertMany(
      Array.from({ length: 6 }, (_, i) => ({
        name: `Sede ${i}`,
        institutionType: "Hospital",
        address: "Calle 1",
        email: `sede${i}@reddevida.test`,
        operatingHours: { mondayToFriday: { open: "08:00", close: "16:00" }, saturday: { open: "08:00", close: "12:00" } },
        dailyDonorCapacity: 50,
      })),
    );
    await syncDemoPopulation({ today: todayKey() });
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it("el modelo aprende de los datos y supera al azar", async () => {
    const { model, byId } = await attendanceRisks();
    expect(model.trained).toBe(true);
    expect(model.auc).not.toBeNull();
    expect(byId.size).toBeGreaterThan(0);

    // El reparto de validación sale del _id, que Mongo genera al azar: el AUC de uno solo
    // varía de una corrida a otra. Se promedian 10 repartos con ids fijos.
    const appointments = await Appointment.find().populate<{ userId: { email: string } }>("userId", "email").lean();
    const records = appointments.map((appointment) => ({
      donorId: appointment.userId.email,
      date: toDateKey(appointment.appointmentDate),
      bookedOn: bookingDay(appointment._id),
      time: toTimeKey(appointment.appointmentDate),
      status: (appointment.status ?? "Pending") as AttendanceRecord["status"],
    }));
    const scores = Array.from({ length: 10 }, (_, split) => {
      const withIds = records.map((record) => ({ ...record, id: `${record.donorId}:${record.date}:${split}` }));
      return trainAttendanceModel(withIds, todayKey()).auc!;
    });
    const mean = scores.reduce((sum, score) => sum + score, 0) / scores.length;
    expect(mean).toBeGreaterThan(0.6);
  });

  it("las reservas cubren los 8 grupos y proponen a quién convocar", async () => {
    const analysis = await stockAnalysis({ demoMode: true });
    expect(analysis.rows).toHaveLength(8);
    for (const [type, list] of Object.entries(analysis.candidates)) {
      expect(list!.every((donor) => donor.email.endsWith("@reddevida.test"))).toBe(true);
      expect(analysis.rows.find((row) => row.bloodType === type)?.status).not.toBe("ok");
    }
  });
});
