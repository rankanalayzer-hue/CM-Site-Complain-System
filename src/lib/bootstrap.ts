import { prisma } from "./db";
import { hashPassword } from "./auth";
import { generateTempPassword, tempPasswordTtlMs } from "./passwords";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Creates the FIRST Admin of a fresh installation. Refuses when an active Admin already
 * exists (from then on Admins are created in the app under Users). The account gets a
 * one-time temporary password that must be changed at first sign-in and expires after
 * TEMP_PASSWORD_TTL_HOURS. The temporary password is returned once and never stored in plaintext.
 */
export async function createFirstAdmin(input: { name: string; email: string }) {
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  if (name.length < 2) throw new Error("Name is required.");
  if (!EMAIL_RE.test(email)) throw new Error("A valid e-mail address is required.");
  if (/@(scms\.local|import\.invalid)$/.test(email)) throw new Error("Use the person's real work e-mail address.");
  if ((await prisma.site.count()) === 0) throw new Error("No sites found: run the migrations and seed first.");
  if (await prisma.user.count({ where: { role: "ADMIN", isActive: true } }))
    throw new Error("An active Admin already exists. Create further accounts in the app (Users).");
  if (await prisma.user.findUnique({ where: { email } })) throw new Error("A user with this e-mail already exists.");
  const tempPassword = generateTempPassword();
  const user = await prisma.user.create({
    data: {
      name,
      email,
      role: "ADMIN",
      passwordHash: await hashPassword(tempPassword),
      mustChangePassword: true,
      tempPasswordExpiresAt: new Date(Date.now() + tempPasswordTtlMs()),
    },
    select: { id: true, email: true, name: true },
  });
  return { user, tempPassword };
}
