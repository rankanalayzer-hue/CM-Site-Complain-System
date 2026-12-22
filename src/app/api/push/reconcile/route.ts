import { SESSION_COOKIE } from "@/lib/auth";
import { json, readJson, withUser } from "@/lib/http";
import { reconcileSubscription } from "@/lib/push/subscriptions";

// Any signed-in user: confirms this browser's push registration belongs to them,
// or removes a previous user's registration from a shared device.
export const POST = withUser(async (req, user) => {
  const body = await readJson(req);
  return json(await reconcileSubscription(user, req.cookies.get(SESSION_COOKIE)?.value, body.endpoint));
});
