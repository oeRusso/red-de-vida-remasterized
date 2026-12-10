import { objectId } from "@/domain/schemas";
import { handler, ok } from "@/server/http";
import { completeDemoAppointment } from "@/server/services/demo";
import { requireSession } from "@/server/session";

/* Solo cuentas demo y solo su propia cita: el servicio lo comprueba contra la base. */
export const POST = handler<{ id: string }>(async (_request, { id }) => {
  const session = await requireSession();
  const result = await completeDemoAppointment(session.userId, objectId.parse(id));
  return ok({ totalPoints: result.totalPoints, newAward: result.newAward?.name ?? null }, "Asistencia simulada: donación registrada.");
});
