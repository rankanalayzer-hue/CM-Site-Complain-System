import type { Role } from "@prisma/client";
import { prisma } from "./db";
import { hashPassword } from "./auth";
import { MANAGEMENT_TEAM_ROLES, ROLE_LABELS } from "./constants";
import { generateTempPassword, tempPasswordTtlMs, validateNewPassword } from "./passwords";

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

const SETUP_ROLES: Role[] = MANAGEMENT_TEAM_ROLES;

type SetupAccount = { role: Role; name: string; email: string; designation: string };

/** "ADMIN|Full Name|name@company.pk|Designation; GM|…" */
export function parseSetupAccounts(text: string | undefined): SetupAccount[] {
  const list = (text ?? "").trim().replace(/^["']|["']$/g, "").split(/[;\n]/).map((s) => s.trim()).filter(Boolean);
  const seen = new Set<string>();
  return list.map((line, i) => {
    const [role = "", name = "", mail = "", designation = ""] = line.split("|").map((s) => s.trim());
    const email = mail.toLowerCase();
    const bad = (why: string) => new Error(`SETUP_ACCOUNTS entry ${i + 1}: ${why}`);
    if (!SETUP_ROLES.includes(role as Role)) throw bad(`role must be one of ${SETUP_ROLES.join(", ")}.`);
    if (name.length < 2) throw bad("name is missing.");
    if (!EMAIL_RE.test(email) || /@(scms\.local|import\.invalid)$/.test(email)) throw bad("a real work e-mail address is needed.");
    if (seen.has(email)) throw bad("this e-mail address is listed twice.");
    seen.add(email);
    return { role: role as Role, name, email, designation: designation || ROLE_LABELS[role as Role] };
  });
}

/**
 * Creates management accounts on a host without a shell (SETUP_ACCOUNTS).
 * - Admin: signs in once with SETUP_ADMIN_PASSWORD, then must choose a new password.
 * - Everyone else: gets a random password nobody knows; the Admin hands out a temporary one with
 *   "Reset password". So no password is printed in the build log.
 * Each listed e-mail is created once only (remembered in Counter), so later deploys never bring
 * back an account whose e-mail was changed. If the Admin has not signed in yet, deploying again
 * renews the first password and its expiry.
 */
export async function setupAccounts(input: { accounts?: string; adminPassword?: string }) {
  const result = { created: 0, renewed: 0, unchanged: 0 };
  for (const a of parseSetupAccounts(input.accounts)) {
    const key = `setup-account:${a.email}`;
    const existing = await prisma.user.findUnique({ where: { email: a.email } });
    const done = existing || (await prisma.counter.findUnique({ where: { key } }));
    const renew = existing?.role === "ADMIN" && existing.isActive && existing.mustChangePassword && Boolean(input.adminPassword);
    if (done && !renew) {
      result.unchanged++;
      continue;
    }
    if (a.role === "ADMIN" && !input.adminPassword) throw new Error("Set SETUP_ADMIN_PASSWORD: the first password for the Admin account.");
    const password = a.role === "ADMIN" ? validateNewPassword(input.adminPassword, { email: a.email }) : generateTempPassword();
    const secret = {
      passwordHash: await hashPassword(password),
      mustChangePassword: true,
      tempPasswordExpiresAt: new Date(Date.now() + tempPasswordTtlMs()),
    };
    if (existing) {
      await prisma.user.update({ where: { id: existing.id }, data: secret });
      result.renewed++;
      continue;
    }
    await prisma.$transaction([
      prisma.user.create({ data: { ...a, ...secret } }),
      prisma.counter.create({ data: { key, value: 1 } }),
    ]);
    result.created++;
  }
  return result;
}
