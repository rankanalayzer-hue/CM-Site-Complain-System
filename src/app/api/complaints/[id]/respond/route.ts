import { respondComplaint, serializeComplaint } from "@/lib/complaints";
import { json, readOptionalJson, withUser } from "@/lib/http";
import { MANAGEMENT_ROLES } from "@/lib/constants";

/** Body (optional): { remark } */
export const POST = withUser<{ id: string }>(
  async (req, user, { id }) => {
    const body = await readOptionalJson(req);
    const { complaint, alreadyResponded } = await respondComplaint(user, id, { remark: body.remark });
    return json({ complaint: serializeComplaint(complaint), alreadyResponded });
  },
  { roles: MANAGEMENT_ROLES },
);
