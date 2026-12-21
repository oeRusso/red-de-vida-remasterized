import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  completionProbability,
  FICTIONAL_DONOR_PATTERN,
  fictionalDonor,
  simulateDonor,
  UPCOMING_DAYS,
} from "@/domain/demo-population";
import { addDays, MEDALS, POINTS_PER_DONATION, todayKey, toDateKey } from "@/domain/rules";
import { connectDB } from "@/server/db";
import { leadDaysOf, syncDemoPopulation } from "@/server/demo-population";
import { Appointment, Award, Donation, Institution, User } from "@/server/models";
import { confirmAppointment } from "@/server/services/appointments";
import { createDemoDonor, demoCanManageAppointment } from "@/server/services/demo";

let server: MongoMemoryServer;
const TODAY = todayKey();
const HOURS = { mondayToFriday: { open: "08:00", close: "16:00" }, saturday: { open: "08:00", close: "12:00" } };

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
  await Institution.insertMany(
    ["Sede A", "Sede B", "Sede C"].map((name, index) => ({
      name,
      institutionType: "Hospital",
      address: "Calle 1",
      email: `sede${index}@reddevida.test`,
      operatingHours: HOURS,
      dailyDonorCapacity: 50,
    })),
  );
});

describe("simulación", () => {
  it("es determinista y respeta una sola pendiente por donante", () => {
    const donor = fictionalDonor(7, TODAY, 3);
    const institutions = [{ operatingHours: HOURS }, { operatingHours: HOURS }, { operatingHours: HOURS }];
    const first = simulateDonor(donor, institutions, TODAY);
    expect(simulateDonor(donor, institutions, TODAY)).toEqual(first);
    expect(first.filter((item) => item.status === "Pending").length).toBeLessThanOrEqual(1);
    expect(first.every((item) => item.date <= addDays(TODAY, UPCOMING_DAYS) && item.bookedOn <= TODAY)).toBe(true);
  });

  it("la probabilidad de concretar baja con la anticipación y en primerizos", () => {
    const base = { reliability: 0, leadDays: 2, firstTime: false, saturday: false, earlyMorning: false };
    expect(completionProbability({ ...base, leadDays: 30 })).toBeLessThan(completionProbability(base));
    expect(completionProbability({ ...base, firstTime: true })).toBeLessThan(completionProbability(base));
  });
});

describe("población en la base", () => {
  it("crea donantes con historia, puntos coherentes y pendientes; repetir no duplica", async () => {
    const first = await syncDemoPopulation({ today: TODAY, size: 40 });
    expect(first.donorsCreated).toBe(40);
    expect(first.donations).toBeGreaterThan(0);

    const again = await syncDemoPopulation({ today: TODAY, size: 40 });
    expect(again).toEqual({ donorsCreated: 0, appointments: 0, donations: 0, confirmed: 0 });

    const donors = await User.find({ email: FICTIONAL_DONOR_PATTERN }).lean();
    for (const donor of donors) {
      expect(donor.totalPoints).toBe(donor.donations.length * POINTS_PER_DONATION);
      expect(await Appointment.countDocuments({ userId: donor._id, status: "Pending" })).toBeLessThanOrEqual(1);
    }
    expect(await Appointment.countDocuments({ status: "Pending" })).toBeGreaterThan(0);

    // La anticipación se lee del _id: la reserva nunca es posterior a la cita.
    const sample = await Appointment.findOne({ status: "Completed" }).lean();
    expect(leadDaysOf(sample!._id, sample!.appointmentDate)).toBeGreaterThanOrEqual(0);
  });

  it("al pasar los días, completa lo que ocurrió y agrega reservas nuevas", async () => {
    await syncDemoPopulation({ today: TODAY, size: 40 });
    const donationsBefore = await Donation.countDocuments();
    const later = addDays(TODAY, 20);
    const result = await syncDemoPopulation({ today: later, size: 40, confirm: (id) => confirmAppointment(id) });

    expect(result.confirmed + result.donations).toBeGreaterThan(0);
    expect(await Donation.countDocuments()).toBeGreaterThan(donationsBefore);
    const pending = await Appointment.find({ status: "Pending" }).select("appointmentDate").lean();
    expect(pending.some((appointment) => toDateKey(appointment.appointmentDate) >= later)).toBe(true);
  });
});

describe("la cuenta demo como administradora", () => {
  it("gestiona citas ficticias pero no las de personas reales", async () => {
    await syncDemoPopulation({ today: TODAY, size: 20 });
    const demo = await createDemoDonor();
    const fictional = await Appointment.findOne({ status: "Pending" }).lean();
    expect(await demoCanManageAppointment(demo.id, String(fictional!._id))).toBe(true);

    const real = await User.create({
      firstName: "Ana",
      lastName: "Paz",
      email: "ana@mail.com",
      password: "Segura123",
      birthday: new Date("1990-01-01"),
      gender: "Female",
      bloodType: "O+",
    });
    const realAppointment = await Appointment.create({
      userId: real._id,
      institutionId: fictional!.institutionId,
      appointmentDate: new Date(`${addDays(TODAY, 30)}T10:00:00.000Z`),
    });
    expect(await demoCanManageAppointment(demo.id, String(realAppointment._id))).toBe(false);
    // Un usuario que no es demo no gana nada por esta vía.
    expect(await demoCanManageAppointment(String(real._id), String(fictional!._id))).toBe(false);
  });
});
