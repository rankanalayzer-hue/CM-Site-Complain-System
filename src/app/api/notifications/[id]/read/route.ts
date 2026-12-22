import { markNotificationRead } from "@/lib/notifications";
import { json, withUser } from "@/lib/http";

export const POST = withUser<{ id: string }>(async (_req, user, { id }) => {
  await markNotificationRead(user, id);
  return json({ ok: true });
});
