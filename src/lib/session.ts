import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Role } from "@prisma/client";
import { getUserBySessionToken, SESSION_COOKIE, type SessionUser } from "./auth";
import { isManagementTeam } from "./constants";

/** Current user for this request (cached per request). */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const store = await cookies();
  return getUserBySessionToken(store.get(SESSION_COOKIE)?.value);
});

export const CHANGE_PASSWORD_PATH = "/account/password";

/**
 * For pages: redirects to /login when signed out, to Change Password while a
 * reset password is pending, and to the user's home when the role is not allowed.
 */
export async function requireUser(
  roles?: Role[],
  opts: { allowPendingPasswordChange?: boolean } = {},
): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) {
    // Expired/invalid session: come back to the same page after signing in.
    const path = (await headers()).get("x-scms-path");
    redirect(path && path !== "/" ? `/login?next=${encodeURIComponent(path)}` : "/login");
  }
  if (user.mustChangePassword && !opts.allowPendingPasswordChange) redirect(CHANGE_PASSWORD_PATH);
  if (roles && !roles.includes(user.role)) redirect(homePathFor(user));
  return user;
}

export function homePathFor(user: Pick<SessionUser, "role" | "mustChangePassword">): string {
  if (user.mustChangePassword) return CHANGE_PASSWORD_PATH;
  return isManagementTeam(user.role) ? "/dashboard" : "/supervisor";
}

export function sessionCookieOptions(expires: Date) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.COOKIE_SECURE === "true",
    path: "/",
    expires,
  };
}
