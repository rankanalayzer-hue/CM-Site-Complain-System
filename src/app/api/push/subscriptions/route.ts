import { SESSION_COOKIE } from "@/lib/auth";
import { json, readJson, withUser } from "@/lib/http";
import { listDevices, registerSubscription, unsubscribeDevice } from "@/lib/push/subscriptions";

export const GET = withUser(async (_req, user) => json({ devices: await listDevices(user) }));

export const POST = withUser(
  async (req, user) => {
    const body = await readJson(req);
    const sub = await registerSubscription(
      user,
      req.cookies.get(SESSION_COOKIE)?.value,
      body as never,
      req.headers.get("user-agent"),
    );
    return json({ id: sub.id, deviceLabel: sub.deviceLabel }, 201);
  },

);

export const DELETE = withUser(async (req, user) => {
  const body = await readJson(req);
  await unsubscribeDevice(user, { endpoint: body.endpoint, id: body.id });
  return json({ ok: true });
});
