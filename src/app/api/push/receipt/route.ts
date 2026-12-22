import type { NextRequest } from "next/server";
import { json, errorResponse } from "@/lib/http";
import { recordReceipt } from "@/lib/push/subscriptions";

// Called by the service worker when a push arrives on the device / is tapped.
// Authenticated by the per-job random receipt token (works even when signed out).
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    await recordReceipt(body.jobId, body.token, body.event);
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
