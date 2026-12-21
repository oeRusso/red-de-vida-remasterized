import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { isDemoEmail, isFictionalEmail, maskEmail, maskName } from "@/domain/demo";
import {
  type AppointmentStatus,
  bookingWindow,
  type BloodType,
  type Gender,
  type OperatingHours,
  todayKey,
} from "@/domain/rules";
import { connectDB } from "./db";
import { Appointment, Donation, User } from "./models";
import { expireOverdueAppointments, lastDonationDate, listAppointments } from "./services/appointments";
import { ensureDemoActivity } from "./services/demo-activity";
import { listInstitutions } from "./services/institutions";
import { getSession } from "./session";

/*
 * Lectura para Server Components: valida la sesión y devuelve objetos planos y
 * acotados. Nada de lo que sale de aquí debe contener _id de Mongoose ni el hash.
 */

type PopulatedInstitution = { name: string; address: string; institutionType: string } | null;

export type ProfileView = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  gender: Gender;
  bloodType: BloodType;
  birthday: string;
  diseases: string[];
  totalPoints: number;
  donationCount: number;
};

export type CurrentUser = {
  profile: ProfileView;
  isAdmin: boolean;
  /** Cuenta temporal de /demo. Sale del email guardado, no del token. */
  isDemo: boolean;
  /** Administradores y cuentas demo; estas últimas, solo sobre datos ficticios. */
  canViewAdmin: boolean;
};

const loadCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const session = await getSession();
  if (!session) return null;
  await connectDB();
  const user = await User.findById(session.userId).lean();
  if (!user) return null;
  const isDemo = isDemoEmail(user.email);
  return {
    isAdmin: session.isAdmin,
    isDemo,
    canViewAdmin: session.isAdmin || isDemo,
    profile: {
      id: String(user._id),
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      gender: user.gender as Gender,
      bloodType: user.bloodType as BloodType,
      birthday: user.birthday.toISOString(),
      diseases: user.diseases.map((disease) => disease.name),
      totalPoints: user.totalPoints ?? 0,
      donationCount: user.donations.length,
    },
  };
});

export const getOptionalUser = loadCurrentUser;

/** Cubre también la sesión válida de un usuario ya borrado. */
export async function requireUser() {
  const current = await loadCurrentUser();
  if (!current) redirect("/login");
  return current;
}

/**
 * El panel también lo usa una cuenta demo: actúa como administradora sobre datos ficticios
 * y no ve ni toca los de personas reales. Cada Route Handler vuelve a comprobarlo:
 * `demoMode` solo decide qué se muestra.
 */
export async function requireAdminUser() {
  const current = await requireUser();
  if (!current.canViewAdmin) redirect("/premios");
  return { ...current, demoMode: !current.isAdmin };
}

export type AppointmentView = {
  id: string;
  date: string;
  status: AppointmentStatus;
  notes: string;
  institutionName: string;
  institutionAddress: string;
};

export type DonationView = {
  id: string;
  number: number;
  date: string;
  institutionName: string;
  institutionAddress: string;
};

/** Instituciones borradas por el legacy dejan la referencia colgando: se muestran sin romper la página. */
const institutionLabel = (institution: PopulatedInstitution) => ({
  institutionName: institution?.name ?? "Institución no disponible",
  institutionAddress: institution?.address ?? "",
});

export async function getDonorHistory(userId: string) {
  await expireOverdueAppointments();
  const [donations, lastAppointment] = await Promise.all([
    Donation.find({ userId }).sort({ donationDate: 1 }).populate("institutionId", "name address").lean(),
    Appointment.findOne({ userId }).sort({ _id: -1 }).populate("institutionId", "name address").lean(),
  ]);

  const donationViews: DonationView[] = donations.map((donation, index) => ({
    id: String(donation._id),
    number: index + 1,
    date: donation.donationDate.toISOString(),
    ...institutionLabel(donation.institutionId as unknown as PopulatedInstitution),
  }));

  const appointment: AppointmentView | null = lastAppointment && {
    id: String(lastAppointment._id),
    date: lastAppointment.appointmentDate.toISOString(),
    status: (lastAppointment.status ?? "Pending") as AppointmentStatus,
    notes: lastAppointment.notes ?? "",
    ...institutionLabel(lastAppointment.institutionId as unknown as PopulatedInstitution),
  };

  return { donations: donationViews.reverse(), lastAppointment: appointment };
}

export async function getBookingContext(profile: ProfileView) {
  await ensureDemoActivity();
  await expireOverdueAppointments();
  const today = todayKey();
  const lastDonation = await lastDonationDate(profile.id);
  const window = bookingWindow(profile.gender, lastDonation, today);
  return {
    hasPending: Boolean(await Appointment.exists({ userId: profile.id, status: "Pending" })),
    window,
    mustWait: window.from > today,
  };
}

export type InstitutionOption = {
  id: string;
  name: string;
  type: string;
  address: string;
  operatingHours: OperatingHours;
};

export async function getInstitutionOptions(): Promise<InstitutionOption[]> {
  const institutions = await listInstitutions();
  return institutions.map((institution) => ({
    id: String(institution._id),
    name: institution.name,
    type: institution.institutionType,
    address: institution.address,
    operatingHours: institution.operatingHours as OperatingHours,
  }));
}

type DonorRef = { firstName: string; lastName: string; email: string };

/**
 * En modo demo, quien se registró de verdad aparece enmascarado y su cita queda bloqueada:
 * el visitante no tiene por qué ver ni tocar datos de otras personas. Las cuentas
 * ficticias se ven enteras y se pueden gestionar.
 */
export function donorLabel(donor: DonorRef | null, demoMode: boolean) {
  if (!donor) return { donorName: "Usuario no disponible", donorEmail: "", locked: demoMode };
  const hide = demoMode && !isFictionalEmail(donor.email);
  return {
    donorName: hide ? maskName(donor.firstName, donor.lastName) : `${donor.firstName} ${donor.lastName}`,
    donorEmail: hide ? maskEmail(donor.email) : donor.email,
    locked: hide,
  };
}

export async function getPendingAppointments({ demoMode }: { demoMode: boolean }) {
  await ensureDemoActivity();
  const appointments = await listAppointments({ status: "Pending" });
  return appointments.map((appointment) => {
    const donor = appointment.userId as unknown as (DonorRef & { bloodType: string }) | null;
    return {
      id: String(appointment._id),
      date: appointment.appointmentDate.toISOString(),
      ...donorLabel(donor, demoMode),
      bloodType: donor?.bloodType ?? "",
      notes: appointment.notes ?? "",
      ...institutionLabel(appointment.institutionId as unknown as PopulatedInstitution),
    };
  });
}
