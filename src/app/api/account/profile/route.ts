import { json, readJson, withUser } from "@/lib/http";
import { updateOwnProfile } from "@/lib/profile";

export const PATCH = withUser(async (req, user) => {
  const result = await updateOwnProfile(user, await readJson(req));
  return json({ ok: true, ...result });
});
