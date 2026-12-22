import { json, readJson, withUser } from "@/lib/http";
import { badRequest } from "@/lib/errors";
import { deleteForEveryone, deleteForMe, editMessage, pinMessage, stopLiveLocation, unpinMessage, updateLiveLocation } from "@/lib/chat";

/**
 * { action: "edit", body } | { action: "pin", duration: "24h" | "7d" | "30d" } | { action: "unpin" }
 * | { action: "location", lat, lng, accuracy } (live location update) | { action: "stopLive" }
 */
export const PATCH = withUser<{ id: string }>(async (req, user, { id }) => {
  const body = await readJson(req);
  switch (body.action) {
    case "edit":
      return json({ ok: true, message: await editMessage(user, id, body.body) });
    case "pin":
      await pinMessage(user, id, body.duration);
      return json({ ok: true });
    case "unpin":
      await unpinMessage(user, id);
      return json({ ok: true });
    case "location":
      await updateLiveLocation(user, id, { lat: body.lat, lng: body.lng, accuracy: body.accuracy });
      return json({ ok: true });
    case "stopLive":
      await stopLiveLocation(user, id);
      return json({ ok: true });
    default:
      throw badRequest("Unknown action.");
  }
});

/** ?for=me (default) or ?for=everyone */
export const DELETE = withUser<{ id: string }>(async (req, user, { id }) => {
  const scope = req.nextUrl.searchParams.get("for") ?? "me";
  if (scope === "everyone") await deleteForEveryone(user, id);
  else if (scope === "me") await deleteForMe(user, id);
  else throw badRequest("Use for=me or for=everyone.");
  return json({ ok: true });
});
