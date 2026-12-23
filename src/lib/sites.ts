import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { badRequest } from "./errors";

/**
 * Sites come from the supervisor accounts: typing a new site name when creating an account adds the
 * site. Management sees every site that has a supervisor account, plus any site with complaints (so
 * history stays reachable after an account is deleted).
 */
export const LISTED_SITES: Prisma.SiteWhereInput = {
  OR: [{ users: { some: { role: "SITE_SUPERVISOR", deletedAt: null } } }, { complaints: { some: {} } }],
};

export const listSites = () =>
  prisma.site.findMany({ where: LISTED_SITES, orderBy: { name: "asc" }, select: { id: true, name: true, area: true } });

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function readSiteName(v: unknown): string {
  const name = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!name) throw badRequest("Site name is required.");
  if (name.length < 2 || name.length > 80) throw badRequest("Site name must be between 2 and 80 characters.");
  return name;
}

/** The site with this name (capitals and extra spaces do not matter), added if it does not exist yet. */
export async function findOrCreateSite(name: string): Promise<{ id: string; name: string }> {
  for (let attempt = 0; ; attempt++) {
    const all = await prisma.site.findMany({ select: { id: true, name: true, code: true } });
    const existing = all.find((s) => sameName(s.name, name));
    if (existing) return { id: existing.id, name: existing.name };
    // Short code from the initials ("Model Town Pump" → MTP), numbered when already in use.
    const initials = (name.match(/[a-z0-9]+/gi) ?? []).map((w) => w[0]!.toUpperCase()).join("").slice(0, 4) || "SITE";
    const used = new Set(all.map((s) => s.code));
    let code = initials;
    for (let n = 2; used.has(code); n++) code = `${initials}${n}`;
    try {
      return await prisma.site.create({ data: { name, code, area: "", address: "" }, select: { id: true, name: true } });
    } catch (err) {
      // Somebody added the same name or code at this moment: look again.
      if ((err as { code?: string }).code !== "P2002" || attempt >= 4) throw err;
    }
  }
}
