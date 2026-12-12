import { handler, ok } from "@/server/http";
import { ensureDemoActivity } from "@/server/services/demo-activity";
import { institutionSchedule } from "@/server/services/institutions";
import { requireSession } from "@/server/session";

export const GET = handler<{ id: string }>(async (_request, { id }) => {
  await requireSession();
  await ensureDemoActivity();
  return ok(await institutionSchedule(id));
});
