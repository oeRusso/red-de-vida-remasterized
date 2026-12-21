import { DomainError } from "@/server/errors";
import { handler, ok } from "@/server/http";
import { confirmAppointment } from "@/server/services/appointments";
import { demoCanManageAppointment } from "@/server/services/demo";
import { requireSession } from "@/server/session";

/* Administrador, o la cuenta demo sobre una cita de un donante ficticio. */
export const PUT = handler<{ id: string }>(async (_request, { id }) => {
  const session = await requireSession();
  if (!session.isAdmin && !(await demoCanManageAppointment(session.userId, id))) {
    throw new DomainError(403, "No tienes permisos para esta acción.");
  }
  return ok(await confirmAppointment(id), "Cita confirmada y donación registrada.");
});
