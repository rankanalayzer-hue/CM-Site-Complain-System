import { json, readJson, withUser } from "@/lib/http";
import { forwardMessage } from "@/lib/chat";

/** { targets: ["group:ALL_STAFF", "sup:<id>", "dm:<id>", ...] } */
export const POST = withUser<{ id: string }>(async (req, user, { id }) => {
  const body = await readJson(req);
  return json({ ok: true, forwarded: await forwardMessage(user, id, body.targets) });
});
