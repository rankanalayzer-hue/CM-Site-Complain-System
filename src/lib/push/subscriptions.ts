import { prisma } from "../db";
import { hashToken, type SessionUser } from "../auth";
import { AppError, badRequest, notFound } from "../errors";
import { formatKarachi } from "../time";
import { isAllowedPushEndpoint, pushConfig } from "./config";
import { newReceiptToken } from "./enqueue";
import { removeSubscription } from "./worker";

export const MAX_DEVICES_PER_USER = 10;
export const TEST_SENDS_PER_10_MIN = 5;

const b64urlBytes = (s: unknown) => {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]+={0,2}$/.test(s)) return -1;
  return Buffer.from(s, "base64url").length;
};

export type SubscriptionInput = {
  endpoint?: unknown;
  keys?: { p256dh?: unknown; auth?: unknown } | null;
  deviceLabel?: unknown;
};

function validate(input: SubscriptionInput) {
  const endpoint = typeof input.endpoint === "string" ? input.endpoint : "";
  if (endpoint.length > 1000 || !isAllowedPushEndpoint(endpoint))
    throw badRequest("This browser's push service is not supported.");
  const p256dh = input.keys?.p256dh as string;
  const auth = input.keys?.auth as string;
  if (b64urlBytes(p256dh) !== 65 || b64urlBytes(auth) !== 16) throw badRequest("Invalid push subscription keys.");
  const label =
    typeof input.deviceLabel === "string" && input.deviceLabel.trim()
      ? input.deviceLabel.trim().slice(0, 60)
      : "Unnamed device";
  return { endpoint, p256dh, auth, deviceLabel: label };
}

/** Management user opts this device in (or refreshes it). Re-registering an endpoint moves it to the current user. */
export async function registerSubscription(
  user: SessionUser,
  sessionToken: string | undefined,
  input: SubscriptionInput,
  userAgent: string | null,
) {

  if (!pushConfig().enabled) throw new AppError(503, "Push notifications are not configured on this server.");
  const v = validate(input);
  const sessionId = sessionToken ? hashToken(sessionToken) : null;
  const existing = await prisma.pushSubscription.findUnique({ where: { endpoint: v.endpoint } });
  const sub = await prisma.$transaction(async (tx) => {
    if (existing && existing.userId !== user.id) {
      // Same browser, different person: the previous owner's device registration ends here.
      await tx.pushJob.updateMany({
        where: { subscriptionId: existing.id, status: { in: ["QUEUED", "RETRYING"] } },
        data: { status: "SKIPPED", lastError: "Device was taken over by another user." },
      });
      await tx.pushSubscription.delete({ where: { id: existing.id } });
    }
    return tx.pushSubscription.upsert({
      where: { endpoint: v.endpoint },
      create: { ...v, userId: user.id, sessionId, userAgent: userAgent?.slice(0, 300) ?? null },
      update: { p256dh: v.p256dh, auth: v.auth, deviceLabel: v.deviceLabel, sessionId, consecutiveFailures: 0 },
    });
  });
  // Keep at most MAX_DEVICES_PER_USER: drop the least recently confirmed ones.
  const extra = await prisma.pushSubscription.findMany({
    where: { userId: user.id },
    orderBy: { updatedAt: "desc" },
    skip: MAX_DEVICES_PER_USER,
    select: { id: true },
  });
  for (const e of extra) await removeSubscription(e.id, "Device limit reached; oldest device removed.");
  return sub;
}

/**
 * Called on every app load and right after sign-in with this browser's current
 * subscription (if any). Keeps the device registered for its owner; if the device
 * is registered to someone else (shared phone, no explicit sign-out), that
 * registration is removed and the browser is told to unsubscribe.
 */
export async function reconcileSubscription(user: SessionUser, sessionToken: string | undefined, endpoint: unknown) {
  if (typeof endpoint !== "string" || !endpoint) return { registered: false, unsubscribeBrowser: false };
  const row = await prisma.pushSubscription.findUnique({ where: { endpoint } });
  if (!row) return { registered: false, unsubscribeBrowser: false };
  if (row.userId !== user.id) {
    await removeSubscription(row.id, "Device signed in by another user.");
    return { registered: false, unsubscribeBrowser: true };
  }
  await prisma.pushSubscription.update({
    where: { id: row.id },
    data: { sessionId: sessionToken ? hashToken(sessionToken) : row.sessionId },
  });
  return { registered: true, unsubscribeBrowser: false, subscriptionId: row.id };
}

export async function unsubscribeDevice(user: SessionUser, by: { endpoint?: unknown; id?: unknown }) {
  const row =
    typeof by.id === "string"
      ? await prisma.pushSubscription.findUnique({ where: { id: by.id } })
      : typeof by.endpoint === "string"
        ? await prisma.pushSubscription.findUnique({ where: { endpoint: by.endpoint } })
        : null;
  if (!row || row.userId !== user.id) throw notFound("Device not found.");
  await removeSubscription(row.id, "Device turned off by the user.");
}

/** Explicit sign-out detaches the device(s) registered through that session, plus the endpoint the browser reported. */
export async function detachOnLogout(sessionToken: string | undefined, endpoint: unknown) {
  if (!sessionToken) return 0;
  const session = await prisma.session.findUnique({ where: { id: hashToken(sessionToken) }, select: { userId: true } });
  if (!session) return 0;
  const rows = await prisma.pushSubscription.findMany({
    where: {
      userId: session.userId,
      OR: [{ sessionId: hashToken(sessionToken) }, ...(typeof endpoint === "string" && endpoint ? [{ endpoint }] : [])],
    },
    select: { id: true },
  });
  for (const r of rows) await removeSubscription(r.id, "User signed out on this device.");
  return rows.length;
}

/** All devices of a user are removed (deactivation, Admin password reset). */
export async function removeAllDevices(userId: string, reason: string) {
  const rows = await prisma.pushSubscription.findMany({ where: { userId }, select: { id: true } });
  for (const r of rows) await removeSubscription(r.id, reason);
}

export async function listDevices(user: SessionUser) {
  const rows = await prisma.pushSubscription.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
  return rows.map((r) => ({
    id: r.id,
    deviceLabel: r.deviceLabel,
    endpointHost: new URL(r.endpoint).host,
    createdAtDisplay: formatKarachi(r.createdAt),
    lastSuccessDisplay: r.lastSuccessAt ? formatKarachi(r.lastSuccessAt) : null,
    endpoint: r.endpoint, // returned only to the owner, so the page can mark "this device"
  }));
}

/** Queues a test push to ONE device of the signed-in user (the browser they are using). */
export async function queueTestPush(user: SessionUser, endpoint: unknown) {

  const sub = typeof endpoint === "string" ? await prisma.pushSubscription.findUnique({ where: { endpoint } }) : null;
  if (!sub || sub.userId !== user.id) throw notFound("This device is not registered for notifications.");
  const recent = await prisma.pushJob.count({
    where: { userId: user.id, kind: "TEST", createdAt: { gt: new Date(Date.now() - 10 * 60_000) } },
  });
  if (recent >= TEST_SENDS_PER_10_MIN) throw new AppError(429, "Too many test notifications. Try again in a few minutes.");
  const job = await prisma.pushJob.create({
    data: {
      kind: "TEST",
      userId: user.id,
      subscriptionId: sub.id,
      title: "Test notification",
      body: "Phone notifications are working on this device.",
      url: "/account/notifications",
      tag: `test-${sub.id}`,
      receiptToken: newReceiptToken(),
    },
  });
  return job.id;
}

export async function getOwnJobStatus(user: SessionUser, id: string) {
  const j = await prisma.pushJob.findUnique({ where: { id } });
  if (!j || j.userId !== user.id) throw notFound("Not found.");
  return {
    id: j.id,
    status: j.status,
    attempts: j.attempts,
    lastStatusCode: j.lastStatusCode,
    lastError: j.lastError,
    acceptedAt: j.acceptedAt?.toISOString() ?? null,
    deviceReceivedAt: j.deviceReceivedAt?.toISOString() ?? null,
  };
}

/** Service-worker callback proving the device received (or the user tapped) a push. Token-authenticated, first write wins. */
export async function recordReceipt(jobId: unknown, token: unknown, event: unknown) {
  if (typeof jobId !== "string" || typeof token !== "string") return false;
  const field = event === "clicked" ? "clickedAt" : "deviceReceivedAt";
  const { count } = await prisma.pushJob.updateMany({
    where: { id: jobId, receiptToken: token, [field]: null },
    data: { [field]: new Date() },
  });
  return count === 1;
}
