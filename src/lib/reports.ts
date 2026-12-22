import type { Role } from "@prisma/client";
import { prisma } from "./db";
import { MANAGEMENT_ROLES } from "./constants";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** "YYYY-MM-DD" in Pakistan time for a date. */
export function karachiDay(d: Date): string {
  return new Date(d.getTime() + 5 * 3600_000).toISOString().slice(0, 10);
}

/**
 * The report's date range: whole days in Pakistan time (UTC+5, no daylight saving).
 * Defaults to the last 30 days. `to` is exclusive (the start of the day after the last day).
 */
export function reportRange(fromDay?: string | null, toDay?: string | null, now = new Date()) {
  const to = toDay && DAY_RE.test(toDay) ? toDay : karachiDay(now);
  const from = fromDay && DAY_RE.test(fromDay) ? fromDay : karachiDay(new Date(now.getTime() - 29 * 86400_000));
  const [a, b] = from <= to ? [from, to] : [to, from];
  const start = new Date(`${a}T00:00:00+05:00`);
  const end = new Date(new Date(`${b}T00:00:00+05:00`).getTime() + 86400_000);
  return { fromDay: a, toDay: b, start, end };
}

export type PersonRow = {
  id: string;
  name: string;
  role: Role;
  isActive: boolean;
  received: number;
  responded: number;
  resolved: number;
  missed: number;
  avgResponseSeconds: number | null;
  avgResolveSeconds: number | null;
  actionSeconds: number;
  actions: number;
};

const avg = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length) : null;
};

/**
 * Per-person figures for the date range: how many complaints reached them (sent, assigned or
 * escalated to them), how many they responded to and how many of those the site supervisor has
 * since marked resolved (supervisors press Resolve, so it counts for whoever handled it), how many moved on from them
 * because a time limit was missed, their average response/resolve times and their action time.
 */
export async function personReport(opts: { start: Date; end: Date; userId?: string | null; siteId?: string | null }) {
  const at = { gte: opts.start, lt: opts.end };
  const site = opts.siteId ? { complaint: { siteId: opts.siteId } } : {};
  const siteDirect = opts.siteId ? { siteId: opts.siteId } : {};
  const users = await prisma.user.findMany({
    where: { role: { in: MANAGEMENT_ROLES }, ...(opts.userId ? { id: opts.userId } : {}) },
    orderBy: [{ role: "asc" }, { name: "asc" }],
    select: { id: true, name: true, role: true, isActive: true },
  });
  const ids = users.map((u) => u.id);

  const [received, missed, responded, resolved, actions] = await Promise.all([
    prisma.complaintEvent.findMany({
      where: { toUserId: { in: ids }, kind: { in: ["ROUTED", "ASSIGNED", "ESCALATED"] }, createdAt: at, ...site },
      select: { toUserId: true, complaintId: true },
    }),
    prisma.complaintEvent.findMany({
      where: { fromUserId: { in: ids }, kind: "ESCALATED", createdAt: at, ...site },
      select: { fromUserId: true, complaintId: true },
    }),
    prisma.complaint.findMany({
      where: { respondedById: { in: ids }, respondedAt: at, ...siteDirect },
      select: { respondedById: true, responseSeconds: true },
    }),
    prisma.complaint.findMany({
      where: { respondedById: { in: ids }, resolvedAt: at, ...siteDirect },
      select: { respondedById: true, resolveSeconds: true },
    }),
    prisma.complaintAction.findMany({
      where: { startedById: { in: ids }, startedAt: at, stoppedAt: { not: null }, ...site },
      select: { startedById: true, seconds: true },
    }),
  ]);

  const distinct = (rows: { k: string | null; c: string }[], id: string) => new Set(rows.filter((r) => r.k === id).map((r) => r.c)).size;

  const rows: PersonRow[] = users.map((u) => {
    const mineResponded = responded.filter((r) => r.respondedById === u.id);
    const mineResolved = resolved.filter((r) => r.respondedById === u.id);
    const mineActions = actions.filter((a) => a.startedById === u.id);
    return {
      ...u,
      received: distinct(received.map((r) => ({ k: r.toUserId, c: r.complaintId })), u.id),
      missed: distinct(missed.map((r) => ({ k: r.fromUserId, c: r.complaintId })), u.id),
      responded: mineResponded.length,
      resolved: mineResolved.length,
      avgResponseSeconds: avg(mineResponded.map((r) => r.responseSeconds)),
      avgResolveSeconds: avg(mineResolved.map((r) => r.resolveSeconds)),
      actionSeconds: mineActions.reduce((s, a) => s + (a.seconds ?? 0), 0),
      actions: mineActions.length,
    };
  });
  return rows;
}

/** The complaints that reached one person in the range (for the person's detail list). */
export async function complaintsReceivedBy(opts: { userId: string; start: Date; end: Date; siteId?: string | null }) {
  const events = await prisma.complaintEvent.findMany({
    where: {
      toUserId: opts.userId,
      kind: { in: ["ROUTED", "ASSIGNED", "ESCALATED"] },
      createdAt: { gte: opts.start, lt: opts.end },
      ...(opts.siteId ? { complaint: { siteId: opts.siteId } } : {}),
    },
    orderBy: { createdAt: "desc" },
    include: {
      complaint: {
        select: {
          id: true,
          reference: true,
          title: true,
          category: true,
          supplyType: true,
          severity: true,
          status: true,
          site: { select: { name: true } },
          respondedById: true,
          resolvedById: true,
        },
      },
    },
    take: 500,
  });
  const seen = new Set<string>();
  return events
    .filter((e) => (seen.has(e.complaintId) ? false : (seen.add(e.complaintId), true)))
    .map((e) => ({ how: e.kind, at: e.createdAt, ...e.complaint }));
}
