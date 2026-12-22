import { startAction, stopAction } from "@/lib/complaints";
import { badRequest } from "@/lib/errors";
import { json, readJson, withUser } from "@/lib/http";
import { MANAGEMENT_ROLES } from "@/lib/constants";

/** Body: { op: "start" | "stop", remark } */
export const POST = withUser<{ id: string }>(
  async (req, user, { id }) => {
    const body = await readJson(req);
    if (body.op === "start") {
      const a = await startAction(user, id, { remark: body.remark });
      return json({ ok: true, action: { id: a.id, startedAt: a.startedAt.toISOString() } }, 201);
    }
    if (body.op === "stop") {
      const a = await stopAction(user, id, { remark: body.remark });
      return json({ ok: true, action: { id: a.id, seconds: a.seconds } });
    }
    throw badRequest('Use op "start" or "stop".');
  },
  { roles: MANAGEMENT_ROLES },
);
