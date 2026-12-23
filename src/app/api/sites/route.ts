import { prisma } from "@/lib/db";
import { json, withUser } from "@/lib/http";
import { LISTED_SITES } from "@/lib/sites";
import { isManagementTeam } from "@/lib/constants";

export const GET = withUser(async (_req, user) => {
  const sites = await prisma.site.findMany({
    where: isManagementTeam(user.role) ? LISTED_SITES : { id: user.siteId ?? "__none__" },
    orderBy: { name: "asc" },
    select: { id: true, code: true, area: true, name: true, address: true },
  });
  return json({ sites });
});
