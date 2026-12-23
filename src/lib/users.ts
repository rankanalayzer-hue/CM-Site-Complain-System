import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { hashPassword, type SessionUser } from "./auth";
import { canManageSupervisorAccounts, canManageUsers } from "./access";
import { badRequest, forbidden, notFound } from "./errors";
import { setPasswordByAdmin, tempPasswordTtlMs, validateNewPassword } from "./passwords";
import { removeAllDevices } from "./push/subscriptions";
import { findOrCreateSite, readSiteName } from "./sites";

const publicUser = {
  id: true,
  email: true,
  name: true,
  designation: true,
  role: true,
  isActive: true,
  mustChangePassword: true,
  siteId: true,
  createdAt: true,
  site: { select: { id: true, name: true } },
} as const;

/**
 * Who manages which accounts:
 * - Site Supervisor accounts: anyone in management (Admin, Senior Manager, GM, HR, Sir Sharjeel) creates,
 *   edits (e-mail, password, site, designation, name) and deletes them. Supervisors cannot sign up themselves.
 * - Management accounts are set up by the system administrator, not from the app. Inside the app only an
 *   Admin may deactivate them or reset their password; everyone edits their own details on My profile.
 */
function assertManagement(actor: SessionUser) {
  if (!canManageSupervisorAccounts(actor)) throw forbidden("Only the management team can manage accounts.");
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readEmail(v: unknown): string {
  const email = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email) || email.length > 200) throw badRequest("A valid e-mail address is required.");
  return email;
}

export function readDesignation(v: unknown, { required }: { required: boolean }): string | null {
  const d = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!d) {
    if (required) throw badRequest("Designation is required.");
    return null;
  }
  if (d.length < 2 || d.length > 80) throw badRequest("Designation must be between 2 and 80 characters.");
  return d;
}

function readOptionalName(v: unknown): string | null {
  const n = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!n) return null;
  if (n.length < 2 || n.length > 100) throw badRequest("Name must be between 2 and 100 characters.");
  return n;
}

/** The site typed by management (siteName, added when new) or an existing one by id. */
async function readSite({ siteId, siteName }: { siteId?: unknown; siteName?: unknown }) {
  if (siteName !== undefined || typeof siteId !== "string" || !siteId) return findOrCreateSite(readSiteName(siteName));
  const site = await prisma.site.findUnique({ where: { id: siteId }, select: { id: true, name: true } });
  if (!site) throw badRequest("Selected site does not exist.");
  return site;
}

async function assertEmailFree(email: string, exceptId?: string) {
  const taken = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (taken && taken.id !== exceptId) throw badRequest("A user with this e-mail already exists.");
}

const defaultName = (designation: string | null, site: string | undefined) => `${designation} – ${site}`;

const isUniqueClash = (err: unknown) => (err as { code?: string }).code === "P2002";

/** Supervisors for everyone in management; an Admin also sees the management accounts. Deleted accounts are hidden. */
export async function listUsers(actor: SessionUser) {
  assertManagement(actor);
  const where: Prisma.UserWhereInput = { deletedAt: null, ...(canManageUsers(actor) ? {} : { role: "SITE_SUPERVISOR" }) };
  return prisma.user.findMany({ where, select: publicUser, orderBy: [{ isActive: "desc" }, { role: "asc" }, { name: "asc" }] });
}

/** Management creates a Site Supervisor account: e-mail, site, password and designation (name optional). */
export async function createUser(
  actor: SessionUser,
  input: { name?: unknown; email?: unknown; password?: unknown; role?: unknown; siteId?: unknown; siteName?: unknown; designation?: unknown },
) {
  assertManagement(actor);
  if (input.role !== undefined && input.role !== "" && input.role !== "SITE_SUPERVISOR")
    throw badRequest("Only Site Supervisor accounts can be created here. Management accounts are set up by the system administrator.");
  const email = readEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  validateNewPassword(password, { email });
  const designation = readDesignation(input.designation, { required: true })!;
  const givenName = readOptionalName(input.name);
  await assertEmailFree(email);
  const site = await readSite(input); // last: may add a new site
  const name = givenName ?? defaultName(designation, site.name);
  try {
    return await prisma.user.create({
      // Management knows this initial password, so the supervisor replaces it at first sign-in.
      data: {
        name, email, designation, role: "SITE_SUPERVISOR", siteId: site.id,
        passwordHash: await hashPassword(password),
        mustChangePassword: true,
        tempPasswordExpiresAt: new Date(Date.now() + tempPasswordTtlMs()),
      },
      select: publicUser,
    });
  } catch (err) {
    if (isUniqueClash(err)) throw badRequest("A user with this e-mail already exists.");
    throw err;
  }
}

async function loadTarget(actor: SessionUser, id: string) {
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, deletedAt: true } });
  if (!target || target.deletedAt) throw notFound("User not found.");
  // Non-Admin management only ever sees supervisor accounts.
  if (target.role !== "SITE_SUPERVISOR" && !canManageUsers(actor)) throw notFound("User not found.");
  return target;
}

export async function updateUser(
  actor: SessionUser,
  id: string,
  input: { isActive?: unknown; siteId?: unknown; siteName?: unknown; password?: unknown; email?: unknown; name?: unknown; designation?: unknown },
) {
  assertManagement(actor);
  const target = await loadTarget(actor, id);
  const supervisor = target.role === "SITE_SUPERVISOR";
  const touchesDetails = [input.siteId, input.siteName, input.email, input.name, input.designation].some((v) => v !== undefined);
  if (!supervisor && touchesDetails)
    throw badRequest("Management accounts edit their own details on My profile.");

  const data: Prisma.UserUpdateInput = {};
  let signOut = false;
  if (input.isActive !== undefined) {
    if (typeof input.isActive !== "boolean") throw badRequest("isActive must be true or false.");
    if (id === actor.id && !input.isActive) throw badRequest("You cannot deactivate your own account.");
    data.isActive = input.isActive;
    if (!input.isActive) signOut = true;
  }
  if (input.designation !== undefined) data.designation = readDesignation(input.designation, { required: true });
  if (input.name !== undefined) {
    const n = readOptionalName(input.name);
    if (!n) throw badRequest("Name must be between 2 and 100 characters.");
    data.name = n;
  }
  if (input.email !== undefined) {
    const email = readEmail(input.email);
    const current = await prisma.user.findUniqueOrThrow({ where: { id }, select: { email: true } });
    if (email !== current.email) {
      await assertEmailFree(email, id);
      data.email = email;
      signOut = true; // the sign-in name changed: sign in again with the new one
    }
  }
  if (input.siteId !== undefined || input.siteName !== undefined) {
    const site = await readSite(input);
    data.site = { connect: { id: site.id } };
    // An automatic name ("Site Supervisor – Old Site") follows the new site.
    const before = await prisma.user.findUniqueOrThrow({ where: { id }, select: { name: true, designation: true, site: { select: { name: true } } } });
    if (input.name === undefined && before.name === defaultName(before.designation, before.site?.name))
      data.name = defaultName((data.designation as string | undefined) ?? before.designation, site.name);
  }
  // Management-chosen password: same routine as Reset Password (temporary, forced change, sessions revoked).
  if (input.password !== undefined) {
    if (typeof input.password !== "string") throw badRequest("Password must be text.");
    await setPasswordByAdmin(actor, id, input.password);
  }

  let user;
  try {
    user = await prisma.$transaction(async (tx) => {
      const user = await tx.user.update({ where: { id }, data, select: publicUser });
      if (signOut) await tx.session.deleteMany({ where: { userId: id } });
      return user;
    });
  } catch (err) {
    if (isUniqueClash(err)) throw badRequest("A user with this e-mail already exists.");
    throw err;
  }
  // Deactivation also stops phone notifications to all of their devices.
  if (data.isActive === false) await removeAllDevices(id, "User was deactivated.");
  return user;
}

/**
 * Management deletes a Site Supervisor account. The person can no longer sign in and disappears from the
 * account list, but the row is kept so complaints, chats and reports still show who did what. The e-mail
 * is released, so a new account can be created with the same address.
 */
export async function deleteUser(actor: SessionUser, id: string) {
  assertManagement(actor);
  const target = await loadTarget(actor, id);
  if (target.role !== "SITE_SUPERVISOR") throw badRequest("Only Site Supervisor accounts can be deleted.");
  const now = new Date();
  await prisma.$transaction([
    prisma.user.update({
      where: { id },
      data: { isActive: false, deletedAt: now, email: `deleted-${id}-${now.getTime()}@deleted.invalid` },
    }),
    prisma.session.deleteMany({ where: { userId: id } }),
  ]);
  await removeAllDevices(id, "Account was deleted.");
  return { ok: true };
}
