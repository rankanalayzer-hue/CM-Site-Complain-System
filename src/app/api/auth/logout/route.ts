import { NextResponse, type NextRequest } from "next/server";
import { deleteSession, SESSION_COOKIE } from "@/lib/auth";
import { isSameOrigin, json } from "@/lib/http";
import { detachOnLogout } from "@/lib/push/subscriptions";

export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return json({ error: "Cross-origin request rejected." }, 403);
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  // The sign-out button reports this browser's push endpoint (if any) so the device stops
  // receiving the signed-out user's alerts – important on shared phones.
  let endpoint: unknown = null;
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) endpoint = (await req.json().catch(() => ({}))).endpoint;
  else if (type.includes("form")) endpoint = (await req.formData().catch(() => null))?.get("endpoint");
  await detachOnLogout(token, endpoint);
  await deleteSession(token);
  const wantsJson = req.headers.get("accept")?.includes("application/json");
  // Relative Location keeps the browser on the host it used (e.g. the PC's LAN address).
  const res = wantsJson ? json({ ok: true }) : new NextResponse(null, { status: 303, headers: { Location: "/login" } });
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
