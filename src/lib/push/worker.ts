import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import type { Prisma, PushJob } from "@prisma/client";
import { prisma } from "../db";
import { isAllowedPushEndpoint } from "./config";
import { topicFor, webPushSender, type PushSender } from "./sender";
import { runEscalations } from "../complaints";

const ESCALATION_EVERY_MS = 15_000;

/**
 * Push delivery worker.
 *
 * - Jobs are claimed with a lease (`lockedBy`/`lockedUntil`) using a conditional
 *   UPDATE, so several workers (or a restarted one) never send the same job at
 *   the same time. A job whose worker died is re-claimed after the lease expires.
 * - Delivery is at-least-once. Every message for a complaint uses the same
 *   notification `tag` (device replaces the old one) and Web Push `Topic`
 *   (push service replaces an undelivered copy), so a rare duplicate send does
 *   not show two notifications.
 * - Eligibility is re-checked right before sending.
 */
export const LEASE_MS = 60_000;
/** Delay before attempt n+1 (index = attempts already made − 1). */
export const BACKOFF_SEC = [30, 120, 600, 1800, 3600];
export const FAILURES_BEFORE_DEVICE_REMOVAL = 3;

export type WorkerOptions = { workerId?: string; sender?: PushSender; batchSize?: number; now?: () => Date };

export const newWorkerId = () => `${hostname()}:${process.pid}:${randomBytes(3).toString("hex")}`;

const due = (now: Date): Prisma.PushJobWhereInput => ({
  OR: [
    { status: { in: ["QUEUED", "RETRYING"] }, nextAttemptAt: { lte: now } },
    { status: "SENDING", lockedUntil: { lt: now } }, // abandoned by a crashed/restarted worker
  ],
});

/** Atomically leases up to `limit` due jobs for this worker. */
export async function claimJobs(workerId: string, now: Date, limit: number): Promise<PushJob[]> {
  const candidates = await prisma.pushJob.findMany({
    where: due(now),
    orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
    take: limit,
    select: { id: true },
  });
  const claimed: PushJob[] = [];
  for (const { id } of candidates) {
    const { count } = await prisma.pushJob.updateMany({
      where: { id, ...due(now) },
      data: {
        status: "SENDING",
        lockedBy: workerId,
        lockedUntil: new Date(now.getTime() + LEASE_MS),
        attempts: { increment: 1 },
      },
    });
    if (count === 1) claimed.push(await prisma.pushJob.findUniqueOrThrow({ where: { id } }));
  }
  return claimed;
}

/** Final update for a job – only applies if this worker still holds the lease. */
async function finish(job: PushJob, workerId: string, data: Parameters<typeof prisma.pushJob.updateMany>[0]["data"]) {
  await prisma.pushJob.updateMany({
    where: { id: job.id, lockedBy: workerId, status: "SENDING" },
    data: { ...data, lockedBy: null, lockedUntil: null },
  });
}

export async function processJob(job: PushJob, workerId: string, sender: PushSender, now: Date): Promise<string> {
  // 1. Re-check recipient and device eligibility at delivery time.
  const [user, sub] = await Promise.all([
    prisma.user.findUnique({ where: { id: job.userId }, select: { isActive: true, role: true } }),
    job.subscriptionId ? prisma.pushSubscription.findUnique({ where: { id: job.subscriptionId } }) : null,
  ]);
  const skip = (reason: string) => finish(job, workerId, { status: "SKIPPED", lastError: reason }).then(() => "SKIPPED");
  if (!user || !user.isActive) return skip("Recipient is deactivated or deleted.");
  if (!sub || sub.userId !== job.userId) return skip("Device was unsubscribed or now belongs to another user.");
  if (!isAllowedPushEndpoint(sub.endpoint)) return skip("Device endpoint is not an allowed push service.");
  if (job.notificationId) {
    const n = await prisma.notification.count({ where: { id: job.notificationId } });
    if (!n) return skip("In-app notification no longer exists.");
  }

  // 2. Send. The payload is encrypted end-to-end; the lock screen only shows the generic title/body.
  const payload = JSON.stringify({
    title: job.title,
    body: job.body,
    url: job.url,
    tag: job.tag,
    jobId: job.id,
    receiptToken: job.receiptToken,
  });
  const res = await sender(sub, payload, { topic: topicFor(job.tag) });

  if (res.ok) {
    await finish(job, workerId, { status: "ACCEPTED", acceptedAt: now, lastStatusCode: res.statusCode, lastError: null });
    await prisma.pushSubscription.update({
      where: { id: sub.id },
      data: { lastSuccessAt: now, consecutiveFailures: 0 },
    });
    return "ACCEPTED";
  }

  // 3. Subscription expired/unsubscribed at the push service: clean it up.
  if (res.statusCode === 404 || res.statusCode === 410) {
    await finish(job, workerId, { status: "EXPIRED", lastStatusCode: res.statusCode, lastError: res.error });
    await removeSubscription(sub.id, "Device subscription expired (push service returned " + res.statusCode + ").");
    return "EXPIRED";
  }

  // 4. Permanent request errors (bad payload / VAPID mismatch) are not retried.
  const permanent = res.statusCode !== null && [400, 401, 403, 413].includes(res.statusCode);
  if (permanent || job.attempts >= job.maxAttempts) {
    await finish(job, workerId, { status: "FAILED", lastStatusCode: res.statusCode, lastError: res.error });
    const updated = await prisma.pushSubscription.update({
      where: { id: sub.id },
      data: { consecutiveFailures: { increment: 1 }, lastFailureAt: now },
    });
    if (updated.consecutiveFailures >= FAILURES_BEFORE_DEVICE_REMOVAL)
      await removeSubscription(sub.id, "Device removed after repeated delivery failures.");
    return "FAILED";
  }

  // 5. Temporary error (429/5xx/network): retry with backoff, honouring Retry-After.
  const backoff = Math.max(BACKOFF_SEC[Math.min(job.attempts - 1, BACKOFF_SEC.length - 1)], res.retryAfterSec ?? 0);
  await finish(job, workerId, {
    status: "RETRYING",
    nextAttemptAt: new Date(now.getTime() + backoff * 1000),
    lastStatusCode: res.statusCode,
    lastError: res.error,
  });
  return "RETRYING";
}

/** Deletes a device and marks its undelivered jobs as skipped. */
export async function removeSubscription(subscriptionId: string, reason: string) {
  await prisma.$transaction([
    prisma.pushJob.updateMany({
      where: { subscriptionId, status: { in: ["QUEUED", "RETRYING"] } },
      data: { status: "SKIPPED", lastError: reason },
    }),
    prisma.pushSubscription.deleteMany({ where: { id: subscriptionId } }),
  ]);
}

/** One polling cycle. Returns the outcomes (useful for tests). */
export async function runOnce(opts: WorkerOptions = {}): Promise<string[]> {
  const workerId = opts.workerId ?? newWorkerId();
  const now = (opts.now ?? (() => new Date()))();
  const jobs = await claimJobs(workerId, now, opts.batchSize ?? 20);
  const out: string[] = [];
  for (const job of jobs) {
    try {
      out.push(await processJob(job, workerId, opts.sender ?? webPushSender, now));
    } catch (e) {
      // Unexpected error: release for a later retry rather than losing the job.
      await finish(job, workerId, {
        status: job.attempts >= job.maxAttempts ? "FAILED" : "RETRYING",
        nextAttemptAt: new Date(now.getTime() + 60_000),
        lastError: `Worker error: ${(e as Error).message}`.slice(0, 300),
      });
      out.push("ERROR");
    }
  }
  return out;
}

async function heartbeat(workerId: string, startedAt: Date, processed: number) {
  await prisma.workerHeartbeat.upsert({
    where: { id: workerId },
    create: { id: workerId, host: hostname(), startedAt, lastSeenAt: new Date(), processed },
    update: { lastSeenAt: new Date(), processed },
  });
}

/** Housekeeping: delete delivery history older than 90 days and dead heartbeats. */
async function housekeeping() {
  const cutoff = new Date(Date.now() - 90 * 86400_000);
  await prisma.pushJob.deleteMany({
    where: { createdAt: { lt: cutoff }, status: { in: ["ACCEPTED", "FAILED", "EXPIRED", "SKIPPED"] } },
  });
  await prisma.workerHeartbeat.deleteMany({ where: { lastSeenAt: { lt: new Date(Date.now() - 7 * 86400_000) } } });
}

/**
 * Long-running loop. Polls every `pollMs`, writes a heartbeat, and stops cleanly
 * when `signal` aborts (SIGTERM/SIGINT): the in-flight batch finishes first;
 * anything left in SENDING is re-claimed by the next worker after the lease.
 */
export async function runWorker(opts: WorkerOptions & { pollMs?: number; signal?: AbortSignal; log?: (m: string) => void } = {}) {
  const workerId = opts.workerId ?? newWorkerId();
  const log = opts.log ?? ((m: string) => console.log(`[push-worker ${workerId}] ${m}`));
  const startedAt = new Date();
  let processed = 0;
  let lastHousekeeping = 0;
  let lastEscalation = 0;
  log("started");
  while (!opts.signal?.aborted) {
    try {
      const out = await runOnce({ ...opts, workerId });
      processed += out.length;
      if (out.length) log(`processed ${out.length}: ${out.join(", ")}`);
      await heartbeat(workerId, startedAt, processed);
      // Complaints past their response/resolve time move up (first person → GM → Director).
      if (Date.now() - lastEscalation > ESCALATION_EVERY_MS) {
        lastEscalation = Date.now();
        const moved = await runEscalations();
        if (moved) log(`escalated ${moved} complaint(s)`);
      }
      if (Date.now() - lastHousekeeping > 3600_000) {
        await housekeeping();
        lastHousekeeping = Date.now();
      }
    } catch (e) {
      log(`cycle error: ${(e as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 2000));
  }
  log("stopped");
}
