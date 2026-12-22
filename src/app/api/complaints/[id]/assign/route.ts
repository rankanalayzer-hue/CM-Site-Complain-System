import { assignComplaint, serializeComplaint } from "@/lib/complaints";
import { json, readJson, withUser } from "@/lib/http";
import { MANAGEMENT_ROLES } from "@/lib/constants";

/** Body: { assigneeId, severity (required for "Other"), remark } */
export const POST = withUser<{ id: string }>(
  async (req, user, { id }) => {
    const body = await readJson(req);
    const complaint = await assignComplaint(user, id, { assigneeId: body.assigneeId, severity: body.severity, remark: body.remark });
    return json({ complaint: serializeComplaint(complaint) });
  },
  { roles: MANAGEMENT_ROLES },
);
