import { randomInt } from "node:crypto";
import { prisma, type Db } from "./db";
import { checkPassword, hashPassword, hashToken, type SessionUser } from "./auth";
import { canManageSupervisorAccounts, canManageUsers } from "./access";
import { AppError, badRequest, forbidden, notFound } from "./errors";
import { clearThrottle, lockedForSeconds, passwordChangeKey, recordFailure } from "./throttle";
import { removeAllDevices } from "./push/subscriptions";

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

/** Shared password rule for Admin-created accounts and Change Password. */
export function validateNewPassword(pw: unknown, opts: { email?: string } = {}): string {
  if (typeof pw !== "string" || pw.length < PASSWORD_MIN || pw.length > PASSWORD_MAX)
    throw badRequest(`Password must be between ${PASSWORD_MIN} and ${PASSWORD_MAX} characters.`);
  if (opts.email && pw.trim().toLowerCase() === opts.email.toLowerCase())
    throw badRequest("Password must not be the same as the e-mail address.");
  return pw;
}

export function tempPasswordTtlMs(): number {
  const h = Number(process.env.TEMP_PASSWORD_TTL_HOURS ?? 72);
  return (Number.isFinite(h) && h > 0 ? h : 72) * 3600_000;
}

// No 0/O/1/l/I to avoid misreading when the Admin passes it on.
const ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** e.g. "k7Hq-29Xm-pR4v" (12 random characters ≈ 69 bits). */
export function generateTempPassword(): string {
  const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

/**
 * The single server-side "admin sets a password" routine, used by both the
 * Reset Password action and PATCH /api/admin/users/:id {password} (management for supervisors, Admin for everyone).
 * The password becomes temporary: the user must change it at next sign-in,
 * it expires after TEMP_PASSWORD_TTL_HOURS, and all existing sessions end.
 */
async function applyAdminPassword(db: Db, userId: string, email: string, plaintext: string) {
  const now = new Date();
  await db.user.update({
    where: { id: userId },
    data: {
      passwordHash: await hashPassword(plaintext),
      mustChangePassword: true,
      tempPasswordExpiresAt: new Date(now.getTime() + tempPasswordTtlMs()),
      passwordChangedAt: now,
    },
  });
  await db.session.deleteMany({ where: { userId } });
  await db.authThrottle.deleteMany({ where: { key: `login:email:${email}` } });
}

export async function setPasswordByAdmin(actor: SessionUser, userId: string, plaintext: string) {
  if (!canManageSupervisorAccounts(actor)) throw forbidden("Only the management team can reset passwords.");
  if (userId === actor.id) throw badRequest("Use Change Password to change your own password.");
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, role: true, deletedAt: true } });
  if (!target || target.deletedAt) throw notFound("User not found.");
  // Anyone in management resets a supervisor's password; only an Admin resets a management account's.
  if (target.role !== "SITE_SUPERVISOR" && !canManageUsers(actor)) throw notFound("User not found.");
  validateNewPassword(plaintext, { email: target.email });
  await prisma.$transaction((tx) => applyAdminPassword(tx, target.id, target.email, plaintext));
  // "Signed out everywhere" includes phone notifications; the user re-enables them after choosing a new password.
  await removeAllDevices(target.id, "Password was reset by an Admin.");
}

/** Admin "Reset Password": returns a one-time temporary password. It is never stored or logged in plaintext. */
export async function resetPasswordWithTemp(actor: SessionUser, userId: string) {
  const tempPassword = generateTempPassword();
  await setPasswordByAdmin(actor, userId, tempPassword);
  return { tempPassword, expiresAt: new Date(Date.now() + tempPasswordTtlMs()) };
}

/**
 * Any signed-in user changes their own password. Requires the current password
 * (throttled) and a matching confirmation. Other sessions of the user are signed out;
 * the session making the request stays signed in.
 */
export async function changeOwnPassword(
  user: SessionUser,
  currentSessionToken: string | undefined,
  input: { currentPassword?: unknown; newPassword?: unknown; confirmPassword?: unknown },
) {
  const key = passwordChangeKey(user.id);
  const wait = await lockedForSeconds([key]);
  if (wait > 0)
    throw new AppError(429, `Too many incorrect attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`);

  const current = typeof input.currentPassword === "string" ? input.currentPassword : "";
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { passwordHash: true, email: true } });
  if (!row) throw notFound("User not found.");
  if (!current || !(await checkPassword(current, row.passwordHash))) {
    await recordFailure([key]);
    throw badRequest("Current password is incorrect.");
  }
  const next = validateNewPassword(input.newPassword, { email: row.email });
  if (input.confirmPassword !== next) throw badRequest("New password and confirmation do not match.");
  if (await checkPassword(next, row.passwordHash)) throw badRequest("New password must be different from the current one.");

  const keep = currentSessionToken ? hashToken(currentSessionToken) : "";
  await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await hashPassword(next),
        mustChangePassword: false,
        tempPasswordExpiresAt: null,
        passwordChangedAt: new Date(),
      },
    }),
    prisma.session.deleteMany({ where: { userId: user.id, id: { not: keep } } }),
  ]);
  await clearThrottle([key.key]);
}
