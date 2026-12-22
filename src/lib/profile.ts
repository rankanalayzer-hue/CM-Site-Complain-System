import { prisma } from "./db";
import { checkPassword, type SessionUser } from "./auth";
import { AppError, badRequest, forbidden, notFound } from "./errors";
import { isManagementTeam } from "./constants";
import { readDesignation } from "./users";
import { clearThrottle, lockedForSeconds, passwordChangeKey, recordFailure } from "./throttle";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ProfileInput = { name?: unknown; email?: unknown; designation?: unknown; currentPassword?: unknown };

/**
 * A management user edits their own name, e-mail and designation (the password is on Change Password).
 * Site Supervisor accounts are managed by the management team, so supervisors cannot edit them here.
 * Role, site and active state never change here. Changing the e-mail (the sign-in name) needs the current password, which
 * shares the Change Password throttle so it cannot be used to guess passwords.
 */
export async function updateOwnProfile(user: SessionUser, input: ProfileInput) {
  if (!isManagementTeam(user.role))
    throw forbidden("Your account details are managed by the management team. Please ask them to change them.");
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { name: true, email: true, designation: true, passwordHash: true } });
  if (!row) throw notFound("User not found.");

  const name = typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : row.name;
  if (name.length < 2 || name.length > 100) throw badRequest("Name must be between 2 and 100 characters.");

  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : row.email;
  if (!EMAIL_RE.test(email) || email.length > 200) throw badRequest("Please enter a valid e-mail address.");

  const designation = input.designation === undefined ? row.designation : readDesignation(input.designation, { required: false });

  const emailChanged = email !== row.email;
  if (emailChanged) {
    const key = passwordChangeKey(user.id);
    const wait = await lockedForSeconds([key]);
    if (wait > 0) throw new AppError(429, `Too many incorrect attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`);
    const current = typeof input.currentPassword === "string" ? input.currentPassword : "";
    if (!current || !(await checkPassword(current, row.passwordHash))) {
      await recordFailure([key]);
      throw badRequest("Enter your current password to change your e-mail.");
    }
    await clearThrottle([key.key]);
    const taken = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (taken && taken.id !== user.id) throw badRequest("That e-mail is already used by another account.");
  }

  if (!emailChanged && name === row.name && designation === row.designation) return { name, email, designation, changed: false };
  try {
    await prisma.user.update({ where: { id: user.id }, data: { name, email, designation } });
  } catch (err) {
    // Unique constraint raced by another request.
    if ((err as { code?: string }).code === "P2002") throw badRequest("That e-mail is already used by another account.");
    throw err;
  }
  return { name, email, designation, changed: true };
}
