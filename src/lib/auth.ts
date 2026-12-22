import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Role } from "@prisma/client";
import { prisma } from "./db";

export const SESSION_COOKIE = "scms_session";

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  siteId: string | null;
  /** True after an Admin reset: only the Change Password screen is available until a new password is set. */
  mustChangePassword: boolean;
  site: { id: string; code: string; name: string; area: string; address: string } | null;
};

const userSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  siteId: true,
  isActive: true,
  mustChangePassword: true,
  site: { select: { id: true, code: true, name: true, area: true, address: true } },
} as const;

export function sessionTtlMs(): number {
  const hours = Number(process.env.SESSION_TTL_HOURS ?? 168);
  return (Number.isFinite(hours) && hours > 0 ? hours : 168) * 3600 * 1000;
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export function checkPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// Used so that unknown e-mails take the same time as wrong passwords.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

/** Returns the user when the credentials are valid and the account is active. */
export async function verifyCredentials(email: string, password: string): Promise<SessionUser | null> {
  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    select: { ...userSelect, passwordHash: true, tempPasswordExpiresAt: true },
  });
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok || !user.isActive) return null;
  // An unused temporary password from an Admin reset stops working after it expires.
  if (user.mustChangePassword && user.tempPasswordExpiresAt && user.tempPasswordExpiresAt.getTime() < Date.now())
    return null;
  const { passwordHash: _ph, isActive: _a, tempPasswordExpiresAt: _t, ...rest } = user;
  return rest;
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionTtlMs());
  await prisma.session.create({ data: { id: hashToken(token), userId, expiresAt } });
  return { token, expiresAt };
}

/** Resolves a session token to an active user. Re-reads role and site from the DB on every request. */
export async function getUserBySessionToken(token: string | undefined | null): Promise<SessionUser | null> {
  if (!token) return null;
  const session = await prisma.session.findUnique({
    where: { id: hashToken(token) },
    select: { expiresAt: true, user: { select: userSelect } },
  });
  if (!session) return null;
  if (session.expiresAt.getTime() < Date.now() || !session.user.isActive) {
    await prisma.session.deleteMany({ where: { id: hashToken(token) } });
    return null;
  }
  const { isActive: _a, ...user } = session.user;
  return user;
}

export async function deleteSession(token: string | undefined | null): Promise<void> {
  if (!token) return;
  await prisma.session.deleteMany({ where: { id: hashToken(token) } });
}
