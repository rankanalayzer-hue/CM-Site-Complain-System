import { createHash, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { errorResponse, json } from "@/lib/http";
import { runEscalations } from "@/lib/complaints";
import { runOnce } from "@/lib/push/worker";

export const dynamic = "force-dynamic";

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * GET /api/cron   (Authorization: Bearer <CRON_SECRET>)
 *
 * For hosts that stop an idle app (e.g. Hostinger web hosting): a cron job calls this every
 * minute. It wakes the app and does one round of the background work: overdue complaints move
 * up and waiting phone notifications are sent. Safe alongside the inline worker.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < 24) return json({ error: "Not found." }, 404);
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!timingSafeEqual(digest(given), digest(secret))) return json({ error: "Not allowed." }, 401);
  try {
    const escalated = await runEscalations();
    let notifications = 0;
    for (let i = 0; i < 5; i++) {
      const n = (await runOnce()).length;
      notifications += n;
      if (n === 0) break;
    }
    return json({ ok: true, escalated, notifications });
  } catch (err) {
    return errorResponse(err);
  }
}
