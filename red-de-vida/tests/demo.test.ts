import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEMO_INITIAL_DONATIONS, isDemoEmail, isFictionalEmail, maskEmail, maskName } from "@/domain/demo";
import { registerSchema } from "@/domain/schemas";
import { addDays, bookingWindow, MEDALS, POINTS_PER_DONATION, slotToDate, todayKey } from "@/domain/rules";
import { connectDB } from "@/server/db";
import { DomainError } from "@/server/errors";
import { Appointment, Award, Donation, Institution, User } from "@/server/models";
import { createAppointment } from "@/server/services/appointments";
import {
  completeDemoAppointment,
  countActiveDemoUsers,
  createDemoDonor,
  isDemoUser,
  purgeExpiredDemoUsers,
} from "@/server/services/demo";
import { registerUser, updateUser } from "@/server/services/users";
import { takeToken } from "@/server/rate-limit";

let server: MongoMemoryServer;

const expectError = async (promise: Promise<unknown>, status: number) => {
  const error = (await promise.catch((caught) => caught)) as DomainError;
  expect(error).toBeInstanceOf(DomainError);
  expect(error.status).toBe(status);
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await connectDB(server.getUri("reddevida"));
  await Promise.all([User.init(), Appointment.init(), Institution.init(), Award.init()]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Appointment.deleteMany({}),
    Donation.deleteMany({}),
    Institution.deleteMany({}),
    Award.deleteMany({}),
  ]);
  await Award.insertMany([...MEDALS]);
  await Institution.create({
    name: "Sede Demo",
    institutionType: "Hospital",
    address: "Calle 1",
    email: "sede@reddevida.test",
    operatingHours: { mondayToFriday: { open: "08:00", close: "16:00" }, saturday: { open: "08:00", close: "12:00" } },
    dailyDonorCapacity: 100,
  });
});

describe("dominio de la demo", () => {
  it("reconoce los emails de la demo y los ficticios", () => {
    expect(isDemoEmail("visitante-ab12@demo.reddevida.test")).toBe(true);
    expect(isDemoEmail("ana@gmail.com")).toBe(false);
    expect(isFictionalEmail("donante3@reddevida.test")).toBe(true);
    expect(isFictionalEmail("visitante-ab@demo.reddevida.test")).toBe(true);
    expect(isFictionalEmail("ana@reddevida.test.com")).toBe(false);
  });

  it("enmascara email y apellido", () => {
    expect(maskEmail("maria.perez@gmail.com")).toBe("m***@g***.com");
    expect(maskName("María", "Pérez")).toBe("María P.");
  });

  it("no deja registrar una cuenta con el dominio de la demo", () => {
    const result = registerSchema.safeParse({
      firstName: "Ana",
      lastName: "Paz",
      birthday: "1990-01-01",
      gender: "Female",
      bloodType: "O+",
      email: "visitante-1@demo.reddevida.test",
      password: "Segura123",
    });
    expect(result.success).toBe(false);
  });

  it("el límite por ventana corta al pasar el máximo y se renueva", () => {
    const now = 1_000_000;
    for (let i = 0; i < 3; i++) expect(takeToken("test", "ip", 3, 1000, now)).toBe(true);
    expect(takeToken("test", "ip", 3, 1000, now)).toBe(false);
    expect(takeToken("test", "otra-ip", 3, 1000, now)).toBe(true);
    expect(takeToken("test", "ip", 3, 1000, now + 1000)).toBe(true);
  });
});

describe("cuenta demo", () => {
  it("nace con historial, puntos, medallas y puede agendar", async () => {
    const { id } = await createDemoDonor();
    const user = await User.findById(id).lean();
    expect(user && isDemoEmail(user.email)).toBe(true);
    expect(user?.totalPoints).toBe(DEMO_INITIAL_DONATIONS * POINTS_PER_DONATION);
    expect(user?.donations).toHaveLength(DEMO_INITIAL_DONATIONS);
    expect(user?.awards).toHaveLength(2);
    expect(await Donation.countDocuments({ userId: id })).toBe(DEMO_INITIAL_DONATIONS);
    expect(await Appointment.countDocuments({ userId: id, status: "Cancelled" })).toBe(1);

    const institution = await Institution.findOne().lean();
    expect(institution?.donations).toHaveLength(DEMO_INITIAL_DONATIONS);

    const last = await Donation.findOne({ userId: id }).sort({ donationDate: -1 }).lean();
    const window = bookingWindow(user!.gender as "Male" | "Female", last!.donationDate, todayKey());
    expect(window.from <= addDays(todayKey(), 7)).toBe(true);
    expect(await isDemoUser(id)).toBe(true);
  });

  it("purga solo las cuentas demo con más de 24 h", async () => {
    const { id } = await createDemoDonor();
    const real = await registerUser({
      firstName: "Ana",
      lastName: "Paz",
      birthday: "1990-01-01",
      gender: "Female",
      bloodType: "O+",
      email: "ana@mail.com",
      password: "Segura123",
      diseases: [],
    });

    expect(await purgeExpiredDemoUsers(new Date())).toBe(0);
    const tomorrow = new Date(Date.now() + 25 * 60 * 60 * 1000);
    expect(await purgeExpiredDemoUsers(tomorrow)).toBe(1);

    expect(await User.exists({ _id: id })).toBeNull();
    expect(await Donation.countDocuments({ userId: id })).toBe(0);
    expect(await User.exists({ _id: real._id })).not.toBeNull();
    expect(await countActiveDemoUsers()).toBe(0);
  });

  it("no deja cambiar el email de una cuenta demo", async () => {
    const { id, email } = await createDemoDonor();
    const user = await User.findById(id).lean();
    const base = { firstName: "Ana", lastName: "Paz", bloodType: "O+" as const, diseases: [] };
    await expectError(updateUser(id, { ...base, email: "otra@mail.com" }), 403);
    await updateUser(id, { ...base, email });
    expect((await User.findById(id).lean())?.email).toBe(user?.email);
  });

  it("simular la asistencia suma la donación y otorga la medalla 3", async () => {
    const { id } = await createDemoDonor();
    const institution = await Institution.findOne().lean();
    // Un lunes de la semana próxima, a las 10: siempre dentro del horario y de la ventana.
    const day = addDays(todayKey(), 8 - new Date(`${todayKey()}T00:00:00Z`).getUTCDay());
    const appointment = await createAppointment(id, {
      institutionId: String(institution!._id),
      appointmentDate: slotToDate(day, "10:00").toISOString(),
    });

    const result = await completeDemoAppointment(id, String(appointment._id));
    expect(result.totalPoints).toBe((DEMO_INITIAL_DONATIONS + 1) * POINTS_PER_DONATION);
    expect(result.newAward?.level).toBe(3);
    await expectError(completeDemoAppointment(id, String(appointment._id)), 409);
  });

  it("solo una cuenta demo puede simular, y solo su propia cita", async () => {
    const demo = await createDemoDonor();
    const other = await createDemoDonor();
    const real = await registerUser({
      firstName: "Ana",
      lastName: "Paz",
      birthday: "1990-01-01",
      gender: "Male",
      bloodType: "O+",
      email: "ana@mail.com",
      password: "Segura123",
      diseases: [],
    });
    const institution = await Institution.findOne().lean();
    const day = addDays(todayKey(), 8 - new Date(`${todayKey()}T00:00:00Z`).getUTCDay());
    const own = await createAppointment(String(real._id), {
      institutionId: String(institution!._id),
      appointmentDate: slotToDate(day, "10:00").toISOString(),
    });
    const demoAppointment = await createAppointment(demo.id, {
      institutionId: String(institution!._id),
      appointmentDate: slotToDate(day, "10:30").toISOString(),
    });

    await expectError(completeDemoAppointment(String(real._id), String(own._id)), 403);
    await expectError(completeDemoAppointment(other.id, String(demoAppointment._id)), 404);
  });
});
