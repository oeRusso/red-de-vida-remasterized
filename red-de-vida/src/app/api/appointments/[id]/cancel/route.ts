import { handler, ok } from "@/server/http";
import { cancelAppointment } from "@/server/services/appointments";
import { demoCanManageAppointment } from "@/server/services/demo";
import { requireSession } from "@/server/session";

/* Dueño de la cita, administrador, o la cuenta demo sobre una cita de un donante ficticio. */
export const PUT = handler<{ id: string }>(async (_request, { id }) => {
  const session = await requireSession();
  const actsAsAdmin = session.isAdmin || (await demoCanManageAppointment(session.userId, id));
  const appointment = await cancelAppointment(id, actsAsAdmin ? undefined : session.userId);
  return ok(appointment, "Cita cancelada.");
});
