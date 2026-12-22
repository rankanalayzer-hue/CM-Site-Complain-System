import type { NextRequest } from "next/server";
import { createSession, SESSION_COOKIE, verifyCredentials } from "@/lib/auth";
import { errorResponse, isSameOrigin, json, readJson } from "@/lib/http";
import { homePathFor, sessionCookieOptions } from "@/lib/session";
import { safeNextPath } from "@/lib/redirects";
import { clearThrottle, clientIp, lockedForSeconds, loginKeys, recordFailure } from "@/lib/throttle";

const GENERIC_FAIL = "Invalid e-mail or password, or the account is deactivated.";

export async function POST(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) return json({ error: "Cross-origin request rejected." }, 403);
    const body = await readJson(req);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!email || !password) return json({ error: GENERIC_FAIL }, 401);

    const keys = loginKeys(email, clientIp(req.headers));
    // Checked before the password: while locked, even the right password is refused.
    const wait = await lockedForSeconds(keys);
    if (wait > 0) {
      const res = json(
        { error: `Too many failed sign-in attempts. Please wait ${Math.ceil(wait / 60)} minute(s) and try again.` },
        429,
      );
      res.headers.set("Retry-After", String(wait));
      return res;
    }

    const user = await verifyCredentials(email, password);
    if (!user) {
      await recordFailure(keys);
      return json({ error: GENERIC_FAIL }, 401);
    }
    await clearThrottle([keys[0].key]);
    const { token, expiresAt } = await createSession(user.id);
    const res = json({
      user: { id: user.id, name: user.name, role: user.role },
      mustChangePassword: user.mustChangePassword,
      // Back to the page that required sign-in (e.g. a complaint opened from a phone notification).
      // Page permissions still apply there; a forced password change comes first.
      redirectTo: user.mustChangePassword ? homePathFor(user) : (safeNextPath(body.next) ?? homePathFor(user)),
    });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(expiresAt));
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
