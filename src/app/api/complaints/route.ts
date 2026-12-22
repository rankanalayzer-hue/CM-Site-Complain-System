import { createComplaint, listComplaints, serializeComplaint } from "@/lib/complaints";
import { json, readJson, withUser } from "@/lib/http";

export const GET = withUser(async (req, user) => {
  const sp = req.nextUrl.searchParams;
  const { items, ...pagination } = await listComplaints(user, {
    status: sp.get("status"),
    siteId: sp.get("site"),
    q: sp.get("q"),
    page: sp.get("page"),
    pageSize: sp.get("pageSize"),
  });
  return json({ complaints: items.map(serializeComplaint), pagination });
});

export const POST = withUser(async (req, user) => {
  const body = await readJson(req);
  // Any siteId in the body is ignored: the site is taken from the supervisor's assignment.
  const complaint = await createComplaint(user, {
    title: body.title,
    category: body.category,
    supplyType: body.supplyType,
    description: body.description,
  });
  return json({ complaint: serializeComplaint(complaint) }, 201);
});
