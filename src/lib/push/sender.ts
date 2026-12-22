import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import https from "node:https";
import webpush from "web-push";
import { pushConfig } from "./config";

export type DeviceSubscription = { endpoint: string; p256dh: string; auth: string };
export type SendResult = { ok: true; statusCode: number } | { ok: false; statusCode: number | null; error: string; retryAfterSec?: number };
export type PushSender = (sub: DeviceSubscription, payload: string, opts: { topic: string }) => Promise<SendResult>;

let agent: https.Agent | undefined;
/** Isolated tests only: trust a local mock push service's self-signed certificate (no global TLS bypass). */
function testAgent(): https.Agent | undefined {
  const caFile = process.env.PUSH_TEST_CA_FILE;
  if (!caFile) return undefined;
  agent ??= new https.Agent({ ca: readFileSync(caFile) });
  return agent;
}

/** Web Push "Topic" header (≤32 URL-safe chars): lets the push service replace an undelivered earlier copy. */
export const topicFor = (tag: string) => createHash("sha256").update(tag).digest("base64url").slice(0, 32);

/** Real sender: encrypts the payload (RFC 8291) and signs with VAPID (RFC 8292). */
export const webPushSender: PushSender = async (sub, payload, opts) => {
  const cfg = pushConfig();
  if (!cfg.enabled) return { ok: false, statusCode: null, error: "Push is not configured (VAPID keys missing)." };
  try {
    const res = await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      payload,
      {
        vapidDetails: { subject: cfg.subject, publicKey: cfg.publicKey, privateKey: cfg.privateKey },
        TTL: 24 * 3600,
        urgency: "high",
        topic: opts.topic,
        timeout: 15_000,
        ...(testAgent() ? { agent: testAgent() } : {}),
      },
    );
    return { ok: true, statusCode: res.statusCode };
  } catch (e) {
    const err = e as { statusCode?: number; body?: string; message?: string; headers?: Record<string, string> };
    const retryAfter = Number(err.headers?.["retry-after"]);
    return {
      ok: false,
      statusCode: err.statusCode ?? null,
      // Push-service error bodies never contain our payload (it is encrypted); keep them short.
      error: (err.body || err.message || "Unknown push error").toString().slice(0, 300),
      retryAfterSec: Number.isFinite(retryAfter) ? retryAfter : undefined,
    };
  }
};
