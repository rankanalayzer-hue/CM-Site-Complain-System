import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db";
import { getComplaintForUser, listComplaints, resolveComplaint, complaintCounts } from "../src/lib/complaints";
import { formatDuration } from "../src/lib/time";
import { resetDb, users } from "./helpers";

type U = Awaited<ReturnType<typeof users>>;
let u: U;
const ZAHOOR = 230;
const FORTRESS = 15;
const base = new Date("2026-01-01T00:00:00Z").getTime();
let oldestZahoorId = "";

/** Walks every page and returns ids in order. */
async function walk(user: U[keyof U], filters: Record<string, unknown> = {}) {
  const first = await listComplaints(user, { ...filters, page: 1 });
  const ids = first.items.map((c) => c.id);
  for (let p = 2; p <= first.totalPages; p++) ids.push(...(await listComplaints(user, { ...filters, page: p })).items.map((c) => c.id));
  return { ids, total: first.total, totalPages: first.totalPages };
}

beforeAll(async () => {
  await resetDb();
  u = await users();
  const zahoorSite = u.supZahoor.siteId!;
  const fortressSite = u.supFortress.siteId!;
  const rows = [];
  for (let i = 0; i < ZAHOOR; i++) {
    // The 30 newest share one timestamp to exercise tie-breaking at page boundaries.
    const t = i >= ZAHOOR - 30 ? base + ZAHOOR * 3600_000 : base + i * 3600_000;
    rows.push({
      reference: `BULK-Z-${String(i).padStart(4, "0")}`,
      title: i === 0 ? "Oldest record: generator belt snapped" : `Zahoor bulk complaint ${i}`,
      category: "OTHER" as const,
      description: `bulk ${i}`,
      siteId: zahoorSite,
      submittedById: u.supZahoor.id,
      submittedAt: new Date(t),
    });
  }
  for (let i = 0; i < FORTRESS; i++) {
    rows.push({
      reference: `BULK-F-${String(i).padStart(4, "0")}`,
      title: `Fortress bulk complaint ${i} generator`,
      category: "OTHER" as const,
      description: `bulk ${i}`,
      siteId: fortressSite,
      submittedById: u.supFortress.id,
      submittedAt: new Date(base + i * 7200_000 + 1800_000),
    });
  }
  await prisma.complaint.createMany({ data: rows });
  oldestZahoorId = (await prisma.complaint.findUniqueOrThrow({ where: { reference: "BULK-Z-0000" } })).id;
});
afterAll(() => prisma.$disconnect());

describe("server-side pagination beyond 200 records", () => {
  it("management can reach every record; no duplicates or gaps across pages", async () => {
    const { ids, total, totalPages } = await walk(u.gm, { status: "all" });
    expect(total).toBe(ZAHOOR + FORTRESS);
    expect(totalPages).toBe(Math.ceil(245 / 25));
    expect(ids).toHaveLength(245);
    expect(new Set(ids).size).toBe(245);
    expect(ids).toContain(oldestZahoorId); // record #245 – beyond the old 200 cap
  });

  it("sort is stable: submittedAt desc, then id desc, including ties at page boundaries", async () => {
    const { ids } = await walk(u.gm, { status: "all" });
    const all = await prisma.complaint.findMany({ select: { id: true, submittedAt: true } });
    const expected = [...all]
      .sort((a, b) => b.submittedAt.getTime() - a.submittedAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
      .map((c) => c.id);
    expect(ids).toEqual(expected);
    // Same query twice gives identical pages.
    const again = await walk(u.gm, { status: "all" });
    expect(again.ids).toEqual(ids);
  });

  it("supervisor totals and pages contain only their own site", async () => {
    const z = await walk(u.supZahoor, { status: "all" });
    expect(z.total).toBe(ZAHOOR);
    expect(new Set(z.ids).size).toBe(ZAHOOR);
    const rows = await prisma.complaint.findMany({ where: { id: { in: z.ids } }, select: { siteId: true } });
    expect(rows.every((r) => r.siteId === u.supZahoor.siteId)).toBe(true);

    const f = await walk(u.supFortress, { status: "all", siteId: u.supZahoor.siteId }); // forced site ignored
    expect(f.total).toBe(FORTRESS);
    expect(await getComplaintForUser(u.supFortress, oldestZahoorId)).toBeNull();
    expect(await complaintCounts(u.supFortress)).toEqual({ open: FORTRESS, resolved: 0 });
  });

  it("search runs over the full allowed set before paging", async () => {
    const r = await listComplaints(u.gm, { status: "all", q: "generator belt" });
    expect(r.total).toBe(1);
    expect(r.items[0].id).toBe(oldestZahoorId);
    // "generator" matches 1 Zahoor + 15 Fortress for management, but only the Zahoor one for its supervisor.
    expect((await listComplaints(u.gm, { status: "all", q: "generator" })).total).toBe(16);
    expect((await listComplaints(u.supZahoor, { status: "all", q: "generator" })).total).toBe(1);
    expect((await listComplaints(u.supFortress, { status: "all", q: "generator belt" })).total).toBe(0);
    // Site filter + search
    expect((await listComplaints(u.gm, { status: "all", q: "generator", siteId: u.supFortress.siteId })).total).toBe(15);
    // Case-insensitive on both SQLite and PostgreSQL, for title, description and reference.
    expect((await listComplaints(u.gm, { status: "all", q: "GENERATOR Belt" })).total).toBe(1);
    expect((await listComplaints(u.gm, { status: "all", q: "Generator" })).total).toBe(16);
    const ref = (await listComplaints(u.gm, { status: "all" })).items[0].reference;
    expect((await listComplaints(u.gm, { status: "all", q: ref.toLowerCase() })).items[0].reference).toBe(ref);
  });

  it("page and pageSize are validated: clamped page, allowed sizes only", async () => {
    const last = await listComplaints(u.gm, { status: "all", page: 999 });
    expect(last.page).toBe(last.totalPages);
    expect(last.items.length).toBe(245 - 25 * (last.totalPages - 1));
    expect((await listComplaints(u.gm, { status: "all", page: -3 })).page).toBe(1);
    expect((await listComplaints(u.gm, { status: "all", page: "abc" })).page).toBe(1);
    expect((await listComplaints(u.gm, { status: "all", pageSize: 100 })).totalPages).toBe(3);
    expect((await listComplaints(u.gm, { status: "all", pageSize: 5000 })).pageSize).toBe(25);
  });

  it("Resolved view keeps resolver, timestamps and saved duration, ordered by resolvedAt", async () => {
    const z = (await listComplaints(u.supZahoor, { status: "open", page: 999 })).items;
    const oldest = z[z.length - 1];
    expect(oldest.id).toBe(oldestZahoorId);
    // Resolve the oldest one (submitted 2026-01-01) – duration is the real elapsed time.
    const resolvedAt = new Date("2026-03-01T10:20:00Z");
    await resolveComplaint(u.supZahoor, oldest.id, { now: resolvedAt });
    await resolveComplaint(u.supZahoor, z[0].id, { now: new Date("2026-03-02T00:00:00Z") });
    const r = await listComplaints(u.supZahoor, { status: "resolved" });
    expect(r.total).toBe(2);
    expect(r.items[0].resolvedAt!.getTime()).toBeGreaterThan(r.items[1].resolvedAt!.getTime());
    const rec = r.items[1];
    expect(rec.reference).toBe("BULK-Z-0000");
    expect(rec.site.name).toBe("Zahoor Elahi Road");
    expect(rec.submittedBy.name).toBe("Supervisor Zahoor Elahi");
    expect(rec.resolvedBy?.name).toBe("Supervisor Zahoor Elahi");
    expect(rec.resolutionSeconds).toBe((resolvedAt.getTime() - base) / 1000);
    expect(formatDuration(rec.resolutionSeconds)).toBe("59 days, 10 hours, 20 minutes");
    expect((await listComplaints(u.gm, { status: "open" })).total).toBe(243);
  });
});
