import { getComplaintForUser, serializeComplaint } from "@/lib/complaints";
import { json, withUser } from "@/lib/http";

export const GET = withUser<{ id: string }>(async (_req, user, { id }) => {
  const complaint = await getComplaintForUser(user, id);
  // 404 (not 403) for other sites' complaints so ids cannot be probed.
  if (!complaint) return json({ error: "Complaint not found." }, 404);
  return json({ complaint: serializeComplaint(complaint) });
});
