import { createECDH, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import webpush from "web-push";
import { prisma } from "../src/lib/db";
import { createSession } from "../src/lib/auth";
import { createComplaint, resolveComplaint, respondComplaint } from "../src/lib/complaints";
import { updateUser } from "../src/lib/users";
import { resetPasswordWithTemp } from "../src/lib/passwords";
import { isAllowedPushEndpoint, COMPLAINT_PUSH_TEXT, PUSH_TEXTS } from "../src/lib/push/config";
import { topicFor, type PushSender, type SendResult } from "../src/lib/push/sender";
import { BACKOFF_SEC, LEASE_MS, claimJobs, processJob, runOnce } from "../src/lib/push/worker";
import {
  TEST_SENDS_PER_10_MIN,
  detachOnLogout,
  getOwnJobStatus,
  listDevices,
  queueTestPush,
  reconcileSubscription,
  recordReceipt,
  registerSubscription,
  unsubscribeDevice,
} from "../src/lib/push/subscriptions";
import { productionConfigProblems } from "../src/lib/prodcheck";
import type { SessionUser } from "../src/lib/auth";
import { failInsertsOn, resetDb, users as baseUsers, asUser } from "./helpers";
import { hashPassword } from "../src/lib/auth";

/** The test complaint (Printer and Toner) goes to the Senior Manager and Admin; a second Admin makes three recipients. */
async function users() {
  const u = await baseUsers();
  if (!(await prisma.user.findUnique({ where: { email: "admin2@scms.local" } }))) {
    await prisma.user.create({
      data: { email: "admin2@scms.local", name: "Second Admin", role: "ADMIN", passwordHash: await hashPassword("x".repeat(12)) },
    });
  }
  return { ...u, admin2: await asUser("admin2@scms.local") };
}

const complaint = { title: "Printer ink has run out", category: "PRINTER_TONER", description: "Secret detail: cabinet 4." };

/** A browser-like subscription: real P-256 public key (65 bytes) and 16-byte auth secret. */
function fakeBrowserSub(label = "Android · Chrome") {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/${randomBytes(12).toString("hex")}`,
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") },
    deviceLabel: label,
  };
}

async function register(user: SessionUser, label?: string, sessionToken?: string) {
  const input = fakeBrowserSub(label);
  const row = await registerSubscription(user, sessionToken, input, "vitest");
  return { ...row, input };
}

type Call = { endpoint: string; payload: string; topic: string };
/** Records every send; responses come from `script` (default: 201 accepted). */
function recordingSender(script: (call: Call, n: number) => SendResult = () => ({ ok: true, statusCode: 201 })) {
  const calls: Call[] = [];
  const sender: PushSender = async (sub, payload, opts) => {
    const call = { endpoint: sub.endpoint, payload, topic: opts.topic };
    calls.push(call);
    return script(call, calls.length);
  };
  return { sender, calls };
}

const at = (base: Date, sec: number) => () => new Date(base.getTime() + sec * 1000);

beforeAll(() => {
  const keys = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = keys.publicKey;
  process.env.VAPID_PRIVATE_KEY = keys.privateKey;
  process.env.VAPID_SUBJECT = "mailto:test@example.invalid";
});
beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

describe("push job creation", () => {
  it("queues one job per device for everyone the complaint is routed to, never for the submitter", async () => {
    const { admin, sm, admin2, supZahoor } = await users();
    await register(admin, "Admin phone");
    await register(admin, "Admin laptop");
    await register(sm);
    await register(admin2);
    const c = await createComplaint(supZahoor, complaint);

    const jobs = await prisma.pushJob.findMany({ include: { user: true, notification: true } });
    expect(jobs).toHaveLength(4);
    expect(jobs.filter((j) => j.userId === admin.id)).toHaveLength(2);
    expect(jobs.filter((j) => j.userId === sm.id)).toHaveLength(1);
    expect(jobs.filter((j) => j.userId === admin2.id)).toHaveLength(1);
    for (const j of jobs) {
      expect(j.kind).toBe("COMPLAINT");
      expect(j.status).toBe("QUEUED");
      expect(j.user.role).not.toBe("SITE_SUPERVISOR");
      // Linked to that user's in-app notification, written in the same transaction.
      expect(j.notification?.recipientId).toBe(j.userId);
      expect(j.notification?.complaintId).toBe(c.id);
      // Generic lock-screen text; complaint details never leave the server in the push.
      expect(j.title).toBe(COMPLAINT_PUSH_TEXT.title);
      expect(j.body).toBe(COMPLAINT_PUSH_TEXT.body);
      expect(`${j.title} ${j.body}`).not.toMatch(/Printer|Zahoor|cabinet/);
      expect(j.url).toBe(`/complaints/${c.id}`);
      expect(j.tag).toBe(`complaint-${c.id}`);
    }
    // In-app notifications are unchanged: one per management user, even those without devices.
    expect(await prisma.notification.count({ where: { complaintId: c.id } })).toBe(3);
  });

  it("if the push jobs cannot be saved, the complaint and its notifications roll back too", async () => {
    const { sm, supZahoor } = await users();
    await register(sm);
    const restore = await failInsertsOn("PushJob");
    try {
      await expect(createComplaint(supZahoor, complaint)).rejects.toThrow();
    } finally {
      await restore();
    }
    expect(await prisma.complaint.count()).toBe(0);
    expect(await prisma.notification.count()).toBe(0);
  });

  it("supervisors can register a device; users without devices just get the in-app notification", async () => {
    const { supZahoor, sm } = await users();
    await registerSubscription(supZahoor, undefined, fakeBrowserSub(), null);
    await createComplaint(supZahoor, complaint);
    expect(await prisma.pushJob.count()).toBe(0); // the submitter is not told about their own complaint
    expect(await prisma.notification.count({ where: { recipientId: sm.id } })).toBe(1);
  });

  it("refuses registration when the server has no VAPID keys", async () => {
    const { sm } = await users();
    const saved = process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    try {
      await expect(registerSubscription(sm, undefined, fakeBrowserSub(), null)).rejects.toMatchObject({ status: 503 });
    } finally {
      process.env.VAPID_PRIVATE_KEY = saved;
    }
  });

  it("rejects malformed keys and non-push-service endpoints (SSRF guard)", async () => {
    const { sm } = await users();
    const good = fakeBrowserSub();
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/x",
      "https://127.0.0.1/admin",
      "https://localhost:3100/api",
      "https://fcm.googleapis.com.evil.example/x",
      "https://user:pw@fcm.googleapis.com/x",
    ]) {
      await expect(registerSubscription(sm, undefined, { ...good, endpoint }, null)).rejects.toMatchObject({ status: 400 });
    }
    await expect(
      registerSubscription(sm, undefined, { ...good, keys: { p256dh: "abc", auth: good.keys.auth } }, null),
    ).rejects.toMatchObject({ status: 400 });
    expect(isAllowedPushEndpoint("https://web.push.apple.com/QK7")).toBe(true);
    expect(isAllowedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(isAllowedPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=x")).toBe(true);
  });

  it("the same device registered twice stays one device (no duplicate jobs)", async () => {
    const { sm, supZahoor } = await users();
    const input = fakeBrowserSub();
    await registerSubscription(sm, undefined, input, null);
    await registerSubscription(sm, undefined, input, null);
    expect(await prisma.pushSubscription.count()).toBe(1);
    await createComplaint(supZahoor, complaint);
    expect(await prisma.pushJob.count()).toBe(1);
  });
});

describe("delivery worker", () => {
  it("sends each job once with an encrypted-payload envelope, stable tag and topic, then marks it accepted", async () => {
    const { admin, sm, admin2, supZahoor } = await users();
    for (const u of [admin, sm, admin2]) await register(u);
    const c = await createComplaint(supZahoor, complaint);
    const { sender, calls } = recordingSender();
    const out = await runOnce({ sender });
    expect(out).toEqual(["ACCEPTED", "ACCEPTED", "ACCEPTED"]);
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      const p = JSON.parse(call.payload);
      expect(p).toMatchObject({ title: COMPLAINT_PUSH_TEXT.title, url: `/complaints/${c.id}`, tag: `complaint-${c.id}` });
      expect(call.payload).not.toMatch(/Printer|Zahoor|cabinet/);
      expect(call.topic).toBe(topicFor(`complaint-${c.id}`));
      expect(call.topic).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    }
    const jobs = await prisma.pushJob.findMany();
    expect(jobs.every((j) => j.status === "ACCEPTED" && j.acceptedAt && j.attempts === 1 && !j.lockedBy)).toBe(true);
    // Nothing left to do: a second cycle sends nothing.
    expect(await runOnce({ sender })).toEqual([]);
    expect(calls).toHaveLength(3);
  });

  it("re-checks eligibility at delivery: deactivated recipients are skipped", async () => {
    const { admin, sm, admin2, supZahoor } = await users();
    await register(admin);
    await register(sm);
    await register(admin2);
    await createComplaint(supZahoor, complaint);
    // After queueing: GM is deactivated and HR demoted directly in the database (bypassing the app's cleanup).
    await prisma.user.update({ where: { id: sm.id }, data: { isActive: false } });
    const { sender, calls } = recordingSender();
    const out = await runOnce({ sender });
    expect(out.sort()).toEqual(["ACCEPTED", "ACCEPTED", "SKIPPED"]);
    expect(calls).toHaveLength(2);
    const skipped = await prisma.pushJob.findMany({ where: { status: "SKIPPED" } });
    expect(skipped.map((j) => j.lastError)).toEqual(["Recipient is deactivated or deleted."]);
  });

  it("deactivating a user in the app removes their devices and cancels pending pushes", async () => {
    const { admin, sm, supZahoor } = await users();
    await register(sm, "phone");
    await register(sm, "laptop");
    await createComplaint(supZahoor, complaint);
    await updateUser(admin, sm.id, { isActive: false });
    expect(await prisma.pushSubscription.count({ where: { userId: sm.id } })).toBe(0);
    const jobs = await prisma.pushJob.findMany({ where: { userId: sm.id } });
    expect(jobs.every((j) => j.status === "SKIPPED")).toBe(true);
    const { sender, calls } = recordingSender();
    await runOnce({ sender });
    expect(calls).toHaveLength(0);
  });

  it("an Admin password reset removes the user's devices", async () => {
    const { admin, admin2 } = await users();
    await register(admin2);
    await resetPasswordWithTemp(admin, admin2.id);
    expect(await prisma.pushSubscription.count({ where: { userId: admin2.id } })).toBe(0);
  });

  it("retries temporary failures with backoff, honours Retry-After, and fails after max attempts", async () => {
    const { sm, supZahoor } = await users();
    await register(sm);
    await createComplaint(supZahoor, complaint);
    const t0 = new Date();
    const { sender, calls } = recordingSender(() => ({ ok: false, statusCode: 503, error: "Service Unavailable" }));

    expect(await runOnce({ sender, now: at(t0, 0) })).toEqual(["RETRYING"]);
    let job = await prisma.pushJob.findFirstOrThrow();
    expect(job.attempts).toBe(1);
    expect(job.nextAttemptAt.getTime()).toBe(t0.getTime() + BACKOFF_SEC[0] * 1000);
    expect(job.lastStatusCode).toBe(503);
    // Not due yet: nothing is sent.
    expect(await runOnce({ sender, now: at(t0, BACKOFF_SEC[0] - 1) })).toEqual([]);

    // 429 with Retry-After longer than the backoff is honoured.
    const slow = recordingSender(() => ({ ok: false, statusCode: 429, error: "Too many", retryAfterSec: 900 }));
    expect(await runOnce({ sender: slow.sender, now: at(t0, BACKOFF_SEC[0]) })).toEqual(["RETRYING"]);
    job = await prisma.pushJob.findFirstOrThrow();
    expect(job.attempts).toBe(2);
    expect(job.nextAttemptAt.getTime()).toBe(t0.getTime() + (BACKOFF_SEC[0] + 900) * 1000);

    // Keep failing until max attempts (6).
    let clock = (job.nextAttemptAt.getTime() - t0.getTime()) / 1000;
    for (let attempt = 3; attempt <= 6; attempt++) {
      const out = await runOnce({ sender, now: at(t0, clock) });
      job = await prisma.pushJob.findFirstOrThrow();
      expect(job.attempts).toBe(attempt);
      expect(out).toEqual([attempt < 6 ? "RETRYING" : "FAILED"]);
      clock = (job.nextAttemptAt.getTime() - t0.getTime()) / 1000;
    }
    expect(job.status).toBe("FAILED");
    expect(await runOnce({ sender, now: at(t0, clock + 99999) })).toEqual([]);
    expect(calls.length + slow.calls.length).toBe(6);
    // One failed job is not enough to drop the device.
    expect(await prisma.pushSubscription.count()).toBe(1);
  });

  it("a retried job succeeds later and resets the device failure counter", async () => {
    const { sm, supZahoor } = await users();
    await register(sm);
    await createComplaint(supZahoor, complaint);
    const t0 = new Date();
    const { sender } = recordingSender((_c, n) => (n === 1 ? { ok: false, statusCode: null, error: "ETIMEDOUT" } : { ok: true, statusCode: 201 }));
    expect(await runOnce({ sender, now: at(t0, 0) })).toEqual(["RETRYING"]);
    expect(await runOnce({ sender, now: at(t0, BACKOFF_SEC[0]) })).toEqual(["ACCEPTED"]);
    const job = await prisma.pushJob.findFirstOrThrow();
    expect(job.attempts).toBe(2);
    expect((await prisma.pushSubscription.findFirstOrThrow()).consecutiveFailures).toBe(0);
  });

  it("410 Gone marks the job expired, deletes the device and cancels its other pending jobs", async () => {
    const { sm, admin, supZahoor, supFortress } = await users();
    const dead = await register(sm, "old phone");
    await register(admin);
    await createComplaint(supZahoor, complaint);
    await createComplaint(supFortress, complaint);
    const { sender } = recordingSender((call) =>
      call.endpoint === dead.endpoint ? { ok: false, statusCode: 410, error: "Gone" } : { ok: true, statusCode: 201 },
    );
    const out = await runOnce({ sender, batchSize: 1 });
    expect(out).toHaveLength(1);
    await runOnce({ sender });
    expect(await prisma.pushSubscription.findUnique({ where: { id: dead.id } })).toBeNull();
    const gmJobs = await prisma.pushJob.findMany({ where: { userId: sm.id } });
    expect(gmJobs.some((j) => j.status === "EXPIRED")).toBe(true);
    expect(gmJobs.every((j) => ["EXPIRED", "SKIPPED"].includes(j.status))).toBe(true);
    expect((await prisma.pushJob.findMany({ where: { userId: admin.id } })).every((j) => j.status === "ACCEPTED")).toBe(true);
    // Future complaints no longer queue for the dead device.
    await createComplaint(supZahoor, complaint);
    expect(await prisma.pushJob.count({ where: { userId: sm.id, status: "QUEUED" } })).toBe(0);
  });

  it("permanent errors are not retried; a device failing 3 jobs in a row is removed", async () => {
    const { sm, supZahoor } = await users();
    await register(sm);
    for (let i = 0; i < 3; i++) await createComplaint(supZahoor, complaint);
    const { sender, calls } = recordingSender(() => ({ ok: false, statusCode: 403, error: "VAPID mismatch" }));
    const out = await runOnce({ sender, batchSize: 1 });
    expect(out).toEqual(["FAILED"]);
    expect((await prisma.pushSubscription.findFirstOrThrow()).consecutiveFailures).toBe(1);
    await runOnce({ sender, batchSize: 1 });
    await runOnce({ sender, batchSize: 1 });
    expect(calls).toHaveLength(3);
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("survives a worker crash: a leased job is re-claimed after the lease, and the dead worker cannot overwrite it", async () => {
    const { sm, supZahoor } = await users();
    await register(sm);
    await createComplaint(supZahoor, complaint);
    const t0 = new Date();
    // Worker A claims the job, then "crashes" before sending.
    const [leased] = await claimJobs("worker-A", t0, 10);
    expect(leased.status).toBe("SENDING");
    const { sender, calls } = recordingSender();
    // Worker B cannot take it while the lease is valid.
    expect(await runOnce({ workerId: "worker-B", sender, now: at(t0, 1) })).toEqual([]);
    // After the lease expires, B re-claims and delivers it.
    expect(await runOnce({ workerId: "worker-B", sender, now: at(t0, LEASE_MS / 1000 + 1) })).toEqual(["ACCEPTED"]);
    // Worker A comes back and tries to finish its stale copy: ignored (lease belongs to B and job is done).
    await processJob(leased, "worker-A", async () => ({ ok: false, statusCode: 500, error: "late" }), at(t0, 120)());
    const job = await prisma.pushJob.findFirstOrThrow();
    expect(job.status).toBe("ACCEPTED");
    expect(job.attempts).toBe(2);
    expect(calls).toHaveLength(1);
  });

  it("two workers running at the same time never send the same job twice", async () => {
    const { admin, sm, admin2, supZahoor } = await users();
    for (const u of [admin, sm, admin2]) {
      await register(u);
      await register(u);
    }
    for (let i = 0; i < 3; i++) await createComplaint(supZahoor, complaint);
    const { sender, calls } = recordingSender();
    const results = await Promise.all([
      runOnce({ workerId: "w1", sender, batchSize: 50 }),
      runOnce({ workerId: "w2", sender, batchSize: 50 }),
      runOnce({ workerId: "w3", sender, batchSize: 50 }),
    ]);
    expect(results.flat()).toHaveLength(18);
    const ids = calls.map((c) => JSON.parse(c.payload).jobId);
    expect(new Set(ids).size).toBe(18);
    expect(await prisma.pushJob.count({ where: { status: "ACCEPTED" } })).toBe(18);
  });

  it("the database refuses a second job for the same notification and device", async () => {
    const { sm, supZahoor } = await users();
    await register(sm);
    await createComplaint(supZahoor, complaint);
    const j = await prisma.pushJob.findFirstOrThrow();
    await expect(
      prisma.pushJob.create({
        data: {
          kind: "COMPLAINT",
          userId: j.userId,
          subscriptionId: j.subscriptionId,
          notificationId: j.notificationId,
          title: "x",
          body: "x",
          url: "/",
          tag: "x",
          receiptToken: "dup",
        },
      }),
    ).rejects.toThrow();
  });
});

describe("device opt-out, sign-out and shared devices", () => {
  it("a user can turn off one device; other devices and other users keep receiving", async () => {
    const { admin, sm, supZahoor } = await users();
    const phone = await register(sm, "phone");
    await register(sm, "laptop");
    await register(admin);
    await unsubscribeDevice(sm, { endpoint: phone.endpoint });
    await createComplaint(supZahoor, complaint);
    const jobs = await prisma.pushJob.findMany({ include: { subscription: true } });
    expect(jobs).toHaveLength(2);
    expect(jobs.map((j) => j.subscription?.deviceLabel).sort()).toEqual(["Android · Chrome", "laptop"]);
  });

  it("a user cannot remove or test another user's device", async () => {
    const { admin, sm, admin2 } = await users();
    const smDevice = await register(sm);
    await expect(unsubscribeDevice(admin2, { id: smDevice.id })).rejects.toMatchObject({ status: 404 });
    await expect(unsubscribeDevice(admin, { endpoint: smDevice.endpoint })).rejects.toMatchObject({ status: 404 });
    await expect(queueTestPush(admin2, smDevice.endpoint)).rejects.toMatchObject({ status: 404 });
    expect((await listDevices(admin2)).length).toBe(0);
    expect(await prisma.pushSubscription.count()).toBe(1);
  });

  it("explicit sign-out detaches only the device used for that session", async () => {
    const { sm, supZahoor } = await users();
    const phoneSession = await createSession(sm.id);
    const laptopSession = await createSession(sm.id);
    const phone = await register(sm, "phone", phoneSession.token);
    const laptop = await register(sm, "laptop", laptopSession.token);
    expect(await detachOnLogout(phoneSession.token, phone.endpoint)).toBe(1);
    expect(await prisma.pushSubscription.findUnique({ where: { id: phone.id } })).toBeNull();
    expect(await prisma.pushSubscription.findUnique({ where: { id: laptop.id } })).not.toBeNull();
    // Closing a tab is not a sign-out: the laptop (whose session simply ended) still receives pushes.
    await createComplaint(supZahoor, complaint);
    expect(await prisma.pushJob.count({ where: { subscriptionId: laptop.id } })).toBe(1);
  });

  it("sign-out detaches the endpoint the browser reports even if it was registered in an earlier session", async () => {
    const { admin2 } = await users();
    const old = await createSession(admin2.id);
    const dev = await register(admin2, "phone", old.token);
    const current = await createSession(admin2.id);
    expect(await detachOnLogout(current.token, dev.endpoint)).toBe(1);
    // ...but never another user's device.
    const { sm } = await users();
    const gmDev = await register(sm);
    expect(await detachOnLogout(current.token, gmDev.endpoint)).toBe(0);
    expect(await prisma.pushSubscription.count()).toBe(1);
  });

  it("shared device: when a different user signs in on the same browser, the previous registration is removed", async () => {
    const { admin, sm, supZahoor } = await users();
    const dev = await register(admin, "shared tablet");
    // GM signs in on the same tablet (admin closed the tab without signing out).
    const r1 = await reconcileSubscription(sm, undefined, dev.endpoint);
    expect(r1).toMatchObject({ registered: false, unsubscribeBrowser: true });
    expect(await prisma.pushSubscription.count()).toBe(0);
    // Supervisors signing in on a device registered to management also clear it.
    const dev2 = await register(admin, "front desk");
    expect(await reconcileSubscription(supZahoor, undefined, dev2.endpoint)).toMatchObject({ unsubscribeBrowser: true });
    expect(await prisma.pushSubscription.count()).toBe(0);
    // The owner reconciling keeps it.
    const dev3 = await register(admin);
    expect(await reconcileSubscription(admin, undefined, dev3.endpoint)).toMatchObject({ registered: true });
  });

  it("re-registering a shared browser moves the device to the new user and cancels the old user's pending pushes", async () => {
    const { admin, admin2, supZahoor } = await users();
    const dev = await register(admin);
    await createComplaint(supZahoor, complaint);
    await registerSubscription(admin2, undefined, dev.input, null);
    const rows = await prisma.pushSubscription.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(admin2.id);
    expect((await prisma.pushJob.findFirstOrThrow({ where: { userId: admin.id } })).status).toBe("SKIPPED");
  });
});

describe("test notification and receipts", () => {
  it("queues a test for the caller's own device only, rate-limited, and reports status", async () => {
    const { sm, admin2 } = await users();
    const dev = await register(sm);
    const jobId = await queueTestPush(sm, dev.endpoint);
    const job = await prisma.pushJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(job).toMatchObject({ kind: "TEST", subscriptionId: dev.id, userId: sm.id, status: "QUEUED" });
    expect((await getOwnJobStatus(sm, jobId)).status).toBe("QUEUED");
    await expect(getOwnJobStatus(admin2, jobId)).rejects.toMatchObject({ status: 404 });
    const { sender, calls } = recordingSender();
    await runOnce({ sender });
    expect(calls).toHaveLength(1);
    expect(calls[0].endpoint).toBe(dev.endpoint);
    expect((await getOwnJobStatus(sm, jobId)).status).toBe("ACCEPTED");
    for (let i = 1; i < TEST_SENDS_PER_10_MIN; i++) await queueTestPush(sm, dev.endpoint);
    await expect(queueTestPush(sm, dev.endpoint)).rejects.toMatchObject({ status: 429 });
  });

  it("supervisors can test their own device; management who handled it get a push when the supervisor resolves", async () => {
    const { supZahoor, admin } = await users();
    const dev = await register(supZahoor, "Supervisor phone");
    await queueTestPush(supZahoor, dev.endpoint);
    await register(admin, "Admin phone");
    const c = await createComplaint(supZahoor, complaint);
    await respondComplaint(admin, c.id);
    const before = await prisma.pushJob.count({ where: { userId: admin.id, kind: "COMPLAINT" } });
    await resolveComplaint(supZahoor, c.id);
    const jobs = await prisma.pushJob.findMany({ where: { userId: admin.id, kind: "COMPLAINT" }, orderBy: { createdAt: "desc" } });
    expect(jobs).toHaveLength(before + 1);
    expect(jobs[0].title).toBe(PUSH_TEXTS.resolved.title);
    expect(`${jobs[0].title} ${jobs[0].body}`).not.toMatch(/Printer|Zahoor|cabinet/);
    expect(await prisma.pushJob.count({ where: { userId: supZahoor.id, kind: "COMPLAINT" } })).toBe(0);
  });

  it("device receipt and tap are recorded only with the job's secret token, once", async () => {
    const { sm } = await users();
    const dev = await register(sm);
    const jobId = await queueTestPush(sm, dev.endpoint);
    const job = await prisma.pushJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(await recordReceipt(jobId, "wrong-token", "received")).toBe(false);
    expect(await recordReceipt(jobId, job.receiptToken, "received")).toBe(true);
    expect(await recordReceipt(jobId, job.receiptToken, "received")).toBe(false);
    expect(await recordReceipt(jobId, job.receiptToken, "clicked")).toBe(true);
    const after = await prisma.pushJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(after.deviceReceivedAt).not.toBeNull();
    expect(after.clickedAt).not.toBeNull();
  });
});

describe("production configuration check", () => {
  const good = {
    DATABASE_URL: "postgresql://u:p@db:5432/scms",
    COOKIE_SECURE: "true",
    APP_URL: "https://complaints.company.com",
    VAPID_PUBLIC_KEY: "pub",
    VAPID_PRIVATE_KEY: "priv",
    VAPID_SUBJECT: "mailto:it@company.com",
  };
  it("accepts a complete production configuration", () => {
    expect(productionConfigProblems(good)).toEqual([]);
  });
  it("flags SQLite, insecure cookies, http URL, dev seed and placeholder contact", () => {
    const p = productionConfigProblems({
      ...good,
      DATABASE_URL: "file:./dev.db",
      COOKIE_SECURE: "false",
      APP_URL: "http://complaints.company.com",
      ALLOW_DEV_SEED: "true",
      SEED_DEV_PASSWORD: "x",
      VAPID_SUBJECT: "mailto:it-admin@example.invalid",
    });
    expect(p).toHaveLength(6);
  });
});
