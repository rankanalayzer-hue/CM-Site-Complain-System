import { NextResponse, type NextRequest } from "next/server";
import type { Role } from "@prisma/client";
import { AppError } from "./errors";
import { getUserBySessionToken, SESSION_COOKIE, type SessionUser } from "./auth";

type Ctx<P> = { params: Promise<P> };
type Handler<P> = (req: NextRequest, user: SessionUser, params: P) => Promise<Response>;

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function errorResponse(err: unknown) {
  if (err instanceof AppError) return json({ error: err.message }, err.status);
  console.error(err);
  return json({ error: "Unexpected server error." }, 500);
}

/** Rejects cross-site state-changing requests (defence in depth on top of SameSite=Lax cookies). */
export function isSameOrigin(req: NextRequest): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return true;
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-browser clients
  try {
    if (new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host"))) return true;
    // Behind a proxy that rewrites Host, the configured public address still counts as our own.
    return process.env.APP_ENV === "production" && new URL(origin).origin === new URL(process.env.APP_URL ?? "").origin;
  } catch {
    return false;
  }
}

/** Wraps an API route: authenticates, optionally checks role, maps errors to JSON. */
export function withUser<P = Record<string, never>>(
  handler: Handler<P>,
  opts: { roles?: Role[]; allowPendingPasswordChange?: boolean } = {},
) {
  return async (req: NextRequest, ctx: Ctx<P>) => {
    try {
      if (!isSameOrigin(req)) return json({ error: "Cross-origin request rejected." }, 403);
      const user = await getUserBySessionToken(req.cookies.get(SESSION_COOKIE)?.value);
      if (!user) return json({ error: "Not signed in." }, 401);
      if (user.mustChangePassword && !opts.allowPendingPasswordChange)
        return json(
          { error: "You must change your password before continuing.", code: "PASSWORD_CHANGE_REQUIRED" },
          403,
        );
      if (opts.roles && !opts.roles.includes(user.role))
        return json({ error: "You do not have permission to do this." }, 403);
      return await handler(req, user, (await ctx.params) as P);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    throw new AppError(400, "Request body must be JSON.");
  }
}

/** Like readJson, but an empty or missing body is just `{}` (for buttons that may send a remark). */
export async function readOptionalJson(req: NextRequest): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text.trim()) return {};
  try {
    const body = JSON.parse(text);
    return body && typeof body === "object" ? body : {};
  } catch {
    throw new AppError(400, "Request body must be JSON.");
  }
}
