import type { PushJobStatus } from "@prisma/client";
import { prisma } from "../db";
import { formatKarachi } from "../time";
import { pushConfig } from "./config";

const STATUSES: PushJobStatus[] = ["QUEUED", "SENDING", "RETRYING", "ACCEPTED", "FAILED", "EXPIRED", "SKIPPED"];

/** Admin diagnostics: worker liveness, job counts by status, recent jobs and registered devices. */
export async function pushDiagnostics() {
  const since = new Date(Date.now() - 24 * 3600_000);
  const [all, last24, workers, jobs, devices] = await Promise.all([
    prisma.pushJob.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.pushJob.groupBy({ by: ["status"], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.workerHeartbeat.findMany({ orderBy: { lastSeenAt: "desc" }, take: 5 }),
    prisma.pushJob.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        user: { select: { name: true, role: true } },
        subscription: { select: { deviceLabel: true } },
        notification: { select: { complaint: { select: { reference: true } } } },
      },
    }),
    prisma.pushSubscription.findMany({
      orderBy: [{ userId: "asc" }, { createdAt: "asc" }],
      include: { user: { select: { name: true, role: true, isActive: true } } },
    }),
  ]);
  const count = (rows: typeof all, s: PushJobStatus) => rows.find((r) => r.status === s)?._count._all ?? 0;
  const newest = workers[0];
  const workerAgeSec = newest ? Math.round((Date.now() - newest.lastSeenAt.getTime()) / 1000) : null;
  return {
    configured: pushConfig().enabled,
    worker: {
      healthy: workerAgeSec !== null && workerAgeSec < 30,
      lastSeenSecondsAgo: workerAgeSec,
      instances: workers.map((w) => ({
        id: w.id,
        host: w.host,
        startedAt: formatKarachi(w.startedAt),
        lastSeen: formatKarachi(w.lastSeenAt),
        processed: w.processed,
      })),
    },
    counts: STATUSES.map((s) => ({ status: s, total: count(all, s), last24h: count(last24, s) })),
    jobs: jobs.map((j) => ({
      id: j.id,
      kind: j.kind,
      createdAt: formatKarachi(j.createdAt),
      recipient: j.user.name,
      role: j.user.role,
      device: j.subscription?.deviceLabel ?? "(device removed)",
      reference: j.notification?.complaint?.reference ?? null,
      status: j.status,
      attempts: j.attempts,
      nextAttemptAt: j.status === "RETRYING" ? formatKarachi(j.nextAttemptAt) : null,
      lastStatusCode: j.lastStatusCode,
      lastError: j.lastError,
      acceptedAt: j.acceptedAt ? formatKarachi(j.acceptedAt) : null,
      deviceReceivedAt: j.deviceReceivedAt ? formatKarachi(j.deviceReceivedAt) : null,
      clickedAt: j.clickedAt ? formatKarachi(j.clickedAt) : null,
    })),
    devices: devices.map((d) => ({
      id: d.id,
      user: d.user.name,
      role: d.user.role,
      userActive: d.user.isActive,
      deviceLabel: d.deviceLabel,
      pushService: new URL(d.endpoint).host,
      createdAt: formatKarachi(d.createdAt),
      lastSuccess: d.lastSuccessAt ? formatKarachi(d.lastSuccessAt) : null,
      consecutiveFailures: d.consecutiveFailures,
    })),
  };
}
