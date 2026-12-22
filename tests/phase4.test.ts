import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db";
import { getUserBySessionToken, createSession, hashPassword } from "../src/lib/auth";
import { complaintCounts, createComplaint, listComplaints, resolveComplaint, respondComplaint } from "../src/lib/complaints";
import { listNotifications, unreadCount } from "../src/lib/notifications";
import { updateOwnProfile } from "../src/lib/profile";
import { resetDb, users } from "./helpers";

/** Admin takes the complaint (Respond); the supervisor who submitted it marks it resolved. */
const adminResolves = async (u: Awaited<ReturnType<typeof users>>, id: string) => {
  await respondComplaint(u.admin, id);
  return resolveComplaint(u.supZahoor, id);
};

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const input = { title: "Printer ink has run out", category: "PRINTER_TONER", description: "No ink left." };

/** A second supervisor at the same site as Zahoor, to prove only the submitter is told. */
async function secondZahoorSupervisor() {
  const site = await prisma.site.findUniqueOrThrow({ where: { code: "ZER" } });
  const row = await prisma.user.create({
    data: { email: "sup.zahoor2@scms.local", name: "Second Zahoor", role: "SITE_SUPERVISOR", siteId: site.id, passwordHash: await hashPassword("x".repeat(12)) },
  });
  const { token } = await createSession(row.id);
  return (await getUserBySessionToken(token))!;
}

describe("resolved notification goes to the management involved", () => {
  it("the people who received or handled it get one notice; other supervisors and uninvolved management get none", async () => {
    const u = await users();
    const other = await secondZahoorSupervisor();
    const c = await createComplaint(u.supZahoor, input); // Printer: Senior Manager and Admin
    const before = { sm: await unreadCount(u.sm), admin: await unreadCount(u.admin) };
    const jobsBefore = await prisma.pushJob.count();

    await adminResolves(u, c.id);

    for (const x of [u.admin, u.sm]) {
      const [n] = await listNotifications(x);
      expect(n.type).toBe("COMPLAINT_RESOLVED");
      expect(n.link).toBe(`/complaints/${c.id}`);
      expect(n.title).toContain(input.title);
      expect(n.message).toContain("Supervisor Zahoor Elahi");
    }
    expect(await unreadCount(u.sm)).toBe(before.sm + 1);
    expect(await unreadCount(u.admin)).toBe(before.admin + 1);
    for (const x of [u.gm, u.hr, u.director, other, u.supFortress, u.supZahoor]) expect(await unreadCount(x)).toBe(0);
    expect(await prisma.pushJob.count()).toBe(jobsBefore); // nobody has a phone registered
  });

  it("resolving twice (or concurrently) notifies once", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, input);
    await respondComplaint(u.admin, c.id);
    await Promise.all([resolveComplaint(u.supZahoor, c.id), resolveComplaint(u.supZahoor, c.id), resolveComplaint(u.admin, c.id).catch(() => null)]);
    await resolveComplaint(u.supZahoor, c.id);
    expect(await prisma.notification.count({ where: { recipientId: u.admin.id, type: "COMPLAINT_RESOLVED" } })).toBe(1);
  });

  it("deactivated management users are not notified", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, input);
    await prisma.user.update({ where: { id: u.sm.id }, data: { isActive: false } });
    await adminResolves(u, c.id);
    expect(await prisma.notification.count({ where: { recipientId: u.sm.id, type: "COMPLAINT_RESOLVED" } })).toBe(0);
    expect(await prisma.notification.count({ where: { recipientId: u.admin.id, type: "COMPLAINT_RESOLVED" } })).toBe(1);
  });
});

describe("My complaints", () => {
  it("lists only what this supervisor submitted, with counts by status", async () => {
    const u = await users();
    const other = await secondZahoorSupervisor();
    const a = await createComplaint(u.supZahoor, input);
    await createComplaint(u.supZahoor, { ...input, title: "Second issue" });
    await createComplaint(other, { ...input, title: "Colleague issue" });
    await adminResolves(u, a.id);

    const mine = await listComplaints(u.supZahoor, { mine: true });
    expect(mine.total).toBe(2);
    expect(mine.items.every((c) => c.submittedById === u.supZahoor.id)).toBe(true);
    expect(await complaintCounts(u.supZahoor, null, { mine: true })).toEqual({ open: 1, resolved: 1 });
    // The site view still shows everyone's complaints at the site.
    expect((await listComplaints(u.supZahoor, {})).total).toBe(3);
  });
});

describe("My profile", () => {
  it("management changes their name and designation without a password", async () => {
    const { hr } = await users();
    const r = await updateOwnProfile(hr, { name: "  Ayesha   Khan  ", designation: " HR  Manager " });
    expect(r).toMatchObject({ name: "Ayesha Khan", designation: "HR Manager", changed: true });
    const row = await prisma.user.findUniqueOrThrow({ where: { id: hr.id } });
    expect(row).toMatchObject({ name: "Ayesha Khan", designation: "HR Manager" });
    await expect(updateOwnProfile(hr, { designation: "x" })).rejects.toThrow(/Designation/);
    expect((await updateOwnProfile(hr, { designation: "" })).designation).toBeNull();
  });

  it("supervisors cannot edit their own account; management does it for them", async () => {
    const { supZahoor } = await users();
    await expect(updateOwnProfile(supZahoor, { name: "Someone Else" })).rejects.toMatchObject({ status: 403 });
  });

  it("changing the e-mail needs the current password and a free address", async () => {
    const { gm, hr } = await users();
    await expect(updateOwnProfile(gm, { email: "new.gm@company.example" })).rejects.toThrow(/current password/);
    await expect(updateOwnProfile(gm, { email: "new.gm@company.example", currentPassword: "wrong-password" })).rejects.toThrow(/current password/);
    const pw = process.env.SEED_DEV_PASSWORD!;
    await expect(updateOwnProfile(gm, { email: hr.email, currentPassword: pw })).rejects.toThrow(/already used/);
    const r = await updateOwnProfile(gm, { email: "New.GM@Company.example", currentPassword: pw });
    expect(r.email).toBe("new.gm@company.example");
  });

  it("rejects bad input and cannot change role or site", async () => {
    const { gm } = await users();
    await expect(updateOwnProfile(gm, { name: "x" })).rejects.toThrow(/Name/);
    await expect(updateOwnProfile(gm, { email: "not-an-email" })).rejects.toThrow(/valid e-mail/);
    await updateOwnProfile(gm, { name: "GM E", role: "ADMIN", siteId: "x" } as never);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: gm.id } });
    expect(row.role).toBe("GM");
    expect(row.siteId).toBeNull();
  });
});
