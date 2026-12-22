import { resolveComplaint, serializeComplaint } from "@/lib/complaints";
import { json, readOptionalJson, withUser } from "@/lib/http";

/** Only the site supervisor who submitted the complaint. Body (optional): { remark } */
export const POST = withUser<{ id: string }>(
  async (req, user, { id }) => {
    const body = await readOptionalJson(req);
    const { complaint, alreadyResolved } = await resolveComplaint(user, id, {}, { remark: body.remark });
    return json({ complaint: serializeComplaint(complaint), alreadyResolved });
  },
  { roles: ["SITE_SUPERVISOR"] },
);
