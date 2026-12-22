import { json, readJson, withUser } from "@/lib/http";
import { queueTestPush } from "@/lib/push/subscriptions";

export const POST = withUser(
  async (req, user) => {
    const body = await readJson(req);
    return json({ jobId: await queueTestPush(user, body.endpoint) }, 202);
  },

);
