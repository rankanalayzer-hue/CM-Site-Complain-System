import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db";
import {
  complaintCounts,
  complaintPermissions,
  createComplaint,
  getComplaintForUser,
  listComplaints,
  resolveComplaint,
  respondComplaint,
  assignComplaint,
  startAction,
} from "../src/lib/complaints";
import { listNotifications, unreadCount } from "../src/lib/notifications";
import { createUser, deleteUser, listUsers, updateUser } from "../src/lib/users";
import { setPasswordByAdmin } from "../src/lib/passwords";
import { verifyCredentials, createSession, getUserBySessionToken } from "../src/lib/auth";
import { routeReviewAlert } from "../src/lib/integrations/google-reviews";
import { SITES } from "../src/lib/constants";
import { canChatDirectly, getGroupChat, listDirectChats, sendDirectMessage, sendToChat } from "../src/lib/chat";
import { updateOwnProfile } from "../src/lib/profile";
import { failInsertsOn, makeLegacy, resetDb, users } from "./helpers";

const printer = { title: "Printer ink has run out", category: "PRINTER_TONER", description: "No ink left in the printer." };
const water = { title: "No drinking water available", category: "INTERNET_ELECTRICITY", description: "Dispenser empty." };

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

describe("seed", () => {
  it("creates exactly the nine specified sites", async () => {
    const sites = await prisma.site.findMany({ orderBy: { code: "asc" } });
    expect(sites).toHaveLength(9);
    for (const s of SITES) {
      expect(sites).toContainEqual(expect.objectContaining({ area: s.area, name: s.name, address: s.address }));
    }
  });
});

describe("complaint submission", () => {
  it("uses the supervisor's assigned site, stores Open status + server timestamp, and a reference", async () => {
    const { supZahoor } = await users();
    const before = Date.now();
    const c = await createComplaint(supZahoor, { ...printer, siteId: "someone-elses-site" } as never);
    expect(c.site.name).toBe("Zahoor Elahi Road");
    expect(c.status).toBe("OPEN");
    expect(c.submittedById).toBe(supZahoor.id);
    expect(c.reference).toMatch(/^CMP-\d{4}-00001$/);
    expect(c.submittedAt.getTime()).toBeGreaterThanOrEqual(before - 5);
    const c2 = await createComplaint(supZahoor, water);
    expect(c2.reference).toMatch(/-00002$/);
  });

  it("notifies the Senior Manager and Admin for Printer and Toner (not GM, HR or Director) in the same transaction", async () => {
    const { admin, gm, hr, sm, director, supZahoor, supFortress } = await users();
    const c = await createComplaint(supZahoor, printer);
    for (const u of [gm, hr, director]) expect(await unreadCount(u)).toBe(0);
    for (const u of [admin, sm]) {
      expect(await unreadCount(u)).toBe(1);
      const [n] = await listNotifications(u);
      expect(n.title).toBe("Printer ink has run out");
      expect(n.siteName).toBe("Zahoor Elahi Road");
      expect(n.link).toBe(`/complaints/${c.id}`);
    }
    expect(await unreadCount(supZahoor)).toBe(0);
    expect(await unreadCount(supFortress)).toBe(0);
  });

  it("does not notify deactivated management users", async () => {
    const { admin, hr, supZahoor } = await users();
    await updateUser(admin, hr.id, { isActive: false });
    await createComplaint(supZahoor, printer);
    expect(await unreadCount(hr)).toBe(0);
    expect(await unreadCount(admin)).toBe(1);
  });

  it("rolls back the complaint when notification creation fails (atomic)", async () => {
    const { supZahoor } = await users();
    // Make the notification insert fail with a trigger, then confirm nothing was saved.
    const restore = await failInsertsOn("Notification");
    try {
      await expect(createComplaint(supZahoor, printer)).rejects.toThrow();
      expect(await prisma.complaint.count()).toBe(0);
    } finally {
      await restore();
    }
  });

  it("rejects management and unassigned supervisors", async () => {
    const { gm, admin } = await users();
    await expect(createComplaint(gm, printer)).rejects.toMatchObject({ status: 403 });
    const orphan = await createUser(admin, {
      name: "No Site", email: "nosite@scms.local", password: "password123", designation: "Site Supervisor",
      siteId: (await prisma.site.findFirstOrThrow()).id,
    });
    await prisma.user.update({ where: { id: orphan.id }, data: { siteId: null } });
    const u = { ...orphan, siteId: null, site: null };
    await expect(createComplaint(u, printer)).rejects.toMatchObject({ status: 400 });
    expect((await listComplaints(u)).items).toHaveLength(0);
  });

  it("concurrent submissions all succeed with unique sequential references (SQLite contention)", async () => {
    const { supZahoor, supFortress, admin } = await users();
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => createComplaint(i % 2 ? supZahoor : supFortress, { ...printer, title: `Burst ${i}` })),
    );
    const refs = results.map((c) => c.reference).sort();
    expect(new Set(refs).size).toBe(30);
    expect(refs[29]).toMatch(/-00030$/);
    expect(await unreadCount(admin)).toBe(30);
  });

  it("validates input", async () => {
    const { supZahoor } = await users();
    await expect(createComplaint(supZahoor, { ...printer, category: "NOPE" })).rejects.toMatchObject({ status: 400 });
    await expect(createComplaint(supZahoor, { ...printer, title: "" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("site access", () => {
  it("supervisors see only their own site in lists, search, counts and detail", async () => {
    const { supZahoor, supFortress, gm, admin } = await users();
    const z = await createComplaint(supZahoor, printer);
    const f = await createComplaint(supFortress, water);

    expect((await listComplaints(supZahoor)).items.map((c) => c.id)).toEqual([z.id]);
    expect((await listComplaints(supFortress)).items.map((c) => c.id)).toEqual([f.id]);
    // Search for the other site's complaint and try to force a site filter.
    expect((await listComplaints(supZahoor, { q: "drinking water" })).items).toHaveLength(0);
    expect((await listComplaints(supZahoor, { siteId: f.siteId })).items).toHaveLength(1); // still own site only
    expect((await listComplaints(supZahoor, { siteId: f.siteId })).items[0].id).toBe(z.id);
    expect(await complaintCounts(supZahoor)).toEqual({ open: 1, resolved: 0 });

    expect(await getComplaintForUser(supZahoor, z.id)).not.toBeNull();
    expect(await getComplaintForUser(supZahoor, f.id)).toBeNull(); // direct id access denied
    expect(await getComplaintForUser(supFortress, z.id)).toBeNull();

    expect((await listComplaints(gm)).items).toHaveLength(0); // not with the GM yet
    expect((await listComplaints(admin)).items).toHaveLength(2);
    expect((await listComplaints(admin, { siteId: f.siteId })).items).toHaveLength(1);
    expect(await getComplaintForUser(admin, f.id)).not.toBeNull();
  });

  it("reassigning a supervisor moves their visibility with the assignment", async () => {
    const { admin, supZahoor, supFortress } = await users();
    const f = await createComplaint(supFortress, water);
    await updateUser(admin, supZahoor.id, { siteId: f.siteId });
    const moved = { ...supZahoor, siteId: f.siteId };
    expect(await getComplaintForUser(moved, f.id)).not.toBeNull();
  });
});

describe("resolution", () => {
  it("the supervisor who submitted it resolves; records resolver, timestamp and duration", async () => {
    const u = await users();
    const submittedAt = new Date("2026-12-04T13:00:00Z"); // Fri 18:00 PKT
    const resolvedAt = new Date("2026-12-07T04:00:00Z"); // Mon 09:00 PKT
    const c = await createComplaint(u.supZahoor, printer, { now: submittedAt });
    await makeLegacy(c.id);
    const { complaint, alreadyResolved } = await resolveComplaint(u.supZahoor, c.id, { now: resolvedAt });
    expect(alreadyResolved).toBe(false);
    expect(complaint.status).toBe("RESOLVED");
    expect(complaint.resolvedById).toBe(u.supZahoor.id);
    expect(complaint.resolvedAt!.toISOString()).toBe(resolvedAt.toISOString());
    expect(complaint.resolutionSeconds).toBe((resolvedAt.getTime() - submittedAt.getTime()) / 1000);
    expect(complaint.resolutionSeconds).toBe(2 * 86400 + 15 * 3600);
  });

  it.each(["admin", "sm", "gm", "hr", "director"] as const)("%s (management) can never resolve", async (who) => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, printer);
    await respondComplaint(u.admin, c.id);
    await expect(resolveComplaint(u[who], c.id)).rejects.toMatchObject({ status: 403 });
    const legacy = await createComplaint(u.supZahoor, printer);
    await makeLegacy(legacy.id);
    await expect(resolveComplaint(u[who], legacy.id)).rejects.toMatchObject({ status: 403 });
    expect((await prisma.complaint.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("OPEN");
  });

  it("another supervisor cannot resolve someone else's complaint", async () => {
    const { supZahoor, supFortress, admin } = await users();
    const c = await createComplaint(supZahoor, printer);
    await expect(resolveComplaint(supFortress, c.id)).rejects.toMatchObject({ status: 404 });
    // Even a supervisor moved to the same site cannot resolve a complaint they did not submit.
    const moved = { ...supFortress, siteId: supZahoor.siteId };
    await prisma.user.update({ where: { id: supFortress.id }, data: { siteId: supZahoor.siteId } });
    await expect(resolveComplaint(moved, c.id)).rejects.toMatchObject({ status: 403 });
    expect(complaintPermissions(moved, (await getComplaintForUser(moved, c.id))!, null).resolve).toBe(false);
    expect(complaintPermissions(admin, (await getComplaintForUser(admin, c.id))!, null).resolve).toBe(false);
    expect(complaintPermissions(supZahoor, (await getComplaintForUser(supZahoor, c.id))!, null).resolve).toBe(true);
  });

  it("after management responds, the supervisor resolves; records response, resolve and total time", async () => {
    const { admin, supZahoor } = await users();
    const t0 = new Date("2026-12-07T04:00:00Z");
    const c = await createComplaint(supZahoor, printer, { now: t0 });
    await respondComplaint(admin, c.id, { remark: "On it" }, { now: new Date(t0.getTime() + 5 * 60_000) });
    const { complaint } = await resolveComplaint(supZahoor, c.id, { now: new Date(t0.getTime() + 25 * 60_000) }, { remark: "Toner replaced" });
    expect(complaint.responseSeconds).toBe(300);
    expect(complaint.resolveSeconds).toBe(1200);
    expect(complaint.resolutionSeconds).toBe(1500);
    expect(complaint.deadlineAt).toBeNull();
  });

  it("the supervisor may resolve before anyone responded (no response time is recorded)", async () => {
    const { supZahoor } = await users();
    const t0 = new Date("2026-12-07T04:00:00Z");
    const c = await createComplaint(supZahoor, printer, { now: t0 });
    const { complaint } = await resolveComplaint(supZahoor, c.id, { now: new Date(t0.getTime() + 10 * 60_000) });
    expect(complaint).toMatchObject({ status: "RESOLVED", responseSeconds: null, resolveSeconds: null, resolutionSeconds: 600 });
  });

  it("retries keep the first resolver, timestamp and duration", async () => {
    const { admin, supZahoor } = await users();
    const c = await createComplaint(supZahoor, printer, { now: new Date(Date.now() - 3600_000) });
    await respondComplaint(admin, c.id);
    const first = await resolveComplaint(supZahoor, c.id);
    const again = await resolveComplaint(supZahoor, c.id, { now: new Date(Date.now() + 86400_000) });
    expect(again.alreadyResolved).toBe(true);
    expect(again.complaint.resolvedById).toBe(supZahoor.id);
    expect(again.complaint.resolvedAt!.getTime()).toBe(first.complaint.resolvedAt!.getTime());
    expect(again.complaint.resolutionSeconds).toBe(first.complaint.resolutionSeconds);
  });

  it("concurrent resolves produce exactly one winner", async () => {
    const u = await users();
    const c = await createComplaint(u.supFortress, water);
    const results = await Promise.all(Array.from({ length: 6 }, () => resolveComplaint(u.supFortress, c.id)));
    const winners = results.filter((r) => !r.alreadyResolved);
    expect(winners).toHaveLength(1);
    const saved = await prisma.complaint.findUniqueOrThrow({ where: { id: c.id } });
    for (const r of results) expect(r.complaint.resolvedAt!.getTime()).toBe(saved.resolvedAt!.getTime());
    expect(saved.resolutionSeconds).toBe(Math.floor((saved.resolvedAt!.getTime() - saved.submittedAt.getTime()) / 1000));
  });

  it("supervisor sees resolved status and duration for own site", async () => {
    const { admin, supZahoor } = await users();
    const c = await createComplaint(supZahoor, printer);
    await respondComplaint(admin, c.id);
    await resolveComplaint(supZahoor, c.id);
    const [row] = (await listComplaints(supZahoor, { status: "resolved" })).items;
    expect(row.status).toBe("RESOLVED");
    expect(row.resolutionSeconds).not.toBeNull();
    expect((await listComplaints(supZahoor, { status: "open" })).items).toHaveLength(0);
  });
});

describe("users and sessions", () => {
  it("every management role creates supervisor accounts (e-mail, site, password, designation); supervisors cannot", async () => {
    const { admin, gm, hr, sm, director, supZahoor } = await users();
    const siteId = (await prisma.site.findFirstOrThrow({ where: { code: "ZER" } })).id;
    const base = { password: "password123", designation: "Site Supervisor", siteId };
    await expect(createUser(supZahoor, { ...base, email: "self@scms.local" })).rejects.toMatchObject({ status: 403 });
    await expect(createUser(admin, { ...base, email: "x@scms.local", siteId: undefined })).rejects.toThrow(/Site name/);
    await expect(createUser(admin, { ...base, email: "x@scms.local", designation: " " })).rejects.toThrow(/Designation/);
    await expect(createUser(admin, { ...base, email: "x@scms.local", password: "short" })).rejects.toThrow(/Password/);
    await expect(createUser(admin, { ...base, email: "not-an-email" })).rejects.toThrow(/e-mail/);
    await expect(createUser(admin, { ...base, email: "hr2@scms.local", role: "HR" })).rejects.toThrow(/Only Site Supervisor/);
    await expect(createUser(gm, { ...base, email: supZahoor.email })).rejects.toThrow(/already exists/);

    for (const [i, actor] of [admin, gm, hr, sm, director].entries()) {
      const u = await createUser(actor, { ...base, email: `New.Sup${i}@scms.local` });
      expect(u).toMatchObject({ role: "SITE_SUPERVISOR", siteId, designation: "Site Supervisor", email: `new.sup${i}@scms.local`, mustChangePassword: true });
      expect(u.name).toBe("Site Supervisor – Zahoor Elahi Road"); // no name given
      expect(await verifyCredentials(`new.sup${i}@scms.local`, "password123")).not.toBeNull();
    }
    const named = await createUser(hr, { ...base, email: "named@scms.local", name: "Ali Raza" });
    expect(named.name).toBe("Ali Raza");
    // Non-Admin management sees only supervisors; Admin also sees management accounts.
    expect((await listUsers(gm)).every((u) => u.role === "SITE_SUPERVISOR")).toBe(true);
    expect((await listUsers(admin)).some((u) => u.role === "HR")).toBe(true);
    await expect(listUsers(supZahoor)).rejects.toMatchObject({ status: 403 });
  });

  it("management changes a supervisor's e-mail, password, site and designation; not management accounts", async () => {
    const { gm, hr, supZahoor } = await users();
    const { token } = await createSession(supZahoor.id);
    const fortress = await prisma.site.findFirstOrThrow({ where: { code: "FST" } });
    const u = await updateUser(gm, supZahoor.id, { email: "Zahoor.New@scms.local", designation: "Senior Supervisor", siteId: fortress.id, name: "Zahoor Sup" });
    expect(u).toMatchObject({ email: "zahoor.new@scms.local", designation: "Senior Supervisor", siteId: fortress.id, name: "Zahoor Sup" });
    expect(await getUserBySessionToken(token)).toBeNull(); // new e-mail: sign in again
    await updateUser(hr, supZahoor.id, { password: "chosen-by-hr-1" });
    expect(await verifyCredentials("zahoor.new@scms.local", "chosen-by-hr-1")).not.toBeNull();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: supZahoor.id } })).mustChangePassword).toBe(true);
    await expect(updateUser(gm, supZahoor.id, { email: hr.email })).rejects.toThrow(/already exists/);
    await expect(updateUser(gm, supZahoor.id, { designation: "" })).rejects.toThrow(/Designation/);
    // GM cannot touch HR's account at all; nobody edits management details from here.
    await expect(updateUser(gm, hr.id, { isActive: false })).rejects.toMatchObject({ status: 404 });
    await expect(setPasswordByAdmin(gm, hr.id, "password-xyz-1")).rejects.toMatchObject({ status: 404 });
  });

  it("deleting a supervisor keeps their complaints, blocks sign-in and frees the e-mail for a new account", async () => {
    const { sm, gm, hr, admin, supZahoor } = await users();
    const c = await createComplaint(supZahoor, printer);
    const { token } = await createSession(supZahoor.id);
    await expect(deleteUser(sm, hr.id)).rejects.toMatchObject({ status: 404 });
    await expect(deleteUser(admin, hr.id)).rejects.toThrow(/Only Site Supervisor/);
    await expect(deleteUser(supZahoor, supZahoor.id)).rejects.toMatchObject({ status: 403 });
    await deleteUser(sm, supZahoor.id);
    expect(await getUserBySessionToken(token)).toBeNull();
    expect(await verifyCredentials("sup.zahoor@scms.local", process.env.SEED_DEV_PASSWORD!)).toBeNull();
    expect((await listUsers(gm)).some((u) => u.id === supZahoor.id)).toBe(false);
    await expect(deleteUser(sm, supZahoor.id)).rejects.toMatchObject({ status: 404 });
    await expect(updateUser(gm, supZahoor.id, { name: "Back" })).rejects.toMatchObject({ status: 404 });
    const kept = await prisma.complaint.findUniqueOrThrow({ where: { id: c.id }, include: { submittedBy: true } });
    expect(kept.submittedBy.name).toBe("Supervisor Zahoor Elahi");

    const again = await createUser(gm, { email: "sup.zahoor@scms.local", password: "fresh-pass-123", designation: "Site Supervisor", siteId: supZahoor.siteId });
    expect(again.id).not.toBe(supZahoor.id);
    expect(await verifyCredentials("sup.zahoor@scms.local", "fresh-pass-123")).not.toBeNull();
  });

  it("deactivation blocks login and ends existing sessions", async () => {
    const { admin, supZahoor } = await users();
    const { token } = await createSession(supZahoor.id);
    expect(await getUserBySessionToken(token)).not.toBeNull();
    await updateUser(admin, supZahoor.id, { isActive: false });
    expect(await getUserBySessionToken(token)).toBeNull();
    expect(await verifyCredentials("sup.zahoor@scms.local", "test-password")).toBeNull();
    await expect(updateUser(admin, admin.id, { isActive: false })).rejects.toMatchObject({ status: 400 });
  });
});

describe("phase 2 scaffold: Google review routing", () => {
  it("maps a Google location id to a site and notifies management once", async () => {
    const { admin, gm, hr } = await users();
    const site = await prisma.site.update({ where: { code: "BKS" }, data: { googleLocationId: "locations/111" } });
    const alert = { googleLocationId: "locations/111", reviewName: "accounts/1/locations/111/reviews/abc", starRating: 2 as const, reviewerName: "A. Customer", comment: "Slow service" };
    expect(await routeReviewAlert(alert)).toEqual({ routed: true, siteId: site.id, notified: 5 });
    expect(await routeReviewAlert(alert)).toEqual({ routed: false, reason: "DUPLICATE" });
    expect(await routeReviewAlert({ ...alert, googleLocationId: "locations/999" })).toEqual({ routed: false, reason: "UNKNOWN_LOCATION" });
    for (const u of [admin, gm, hr]) expect((await listNotifications(u))[0].type).toBe("GOOGLE_REVIEW");
  });
});

describe("QA (view-only member of the management team)", () => {
  it("sees every complaint and site, but cannot create, respond, assign, act on or resolve anything", async () => {
    const u = await users();
    const a = await createComplaint(u.supZahoor, { title: "Printer jam", category: "PRINTER_TONER", description: "Jammed again" });
    const b = await createComplaint(u.supFortress, { title: "Gateway down", category: "GATEWAY_SOFTWARE", description: "No connection" });
    expect((await listComplaints(u.qa, { status: "all" })).total).toBe(2);
    expect(await getComplaintForUser(u.qa, b.id)).not.toBeNull();
    expect(await unreadCount(u.qa)).toBe(0); // monitors; is not part of the routing
    const c = (await getComplaintForUser(u.qa, a.id))!;
    expect(Object.values(complaintPermissions(u.qa, c, null)).every((v) => v === false)).toBe(true);

    await expect(createComplaint(u.qa, { title: "QA test", category: "OTHER", description: "Should fail" })).rejects.toMatchObject({ status: 403 });
    await expect(respondComplaint(u.qa, a.id)).rejects.toMatchObject({ status: 403 });
    await expect(assignComplaint(u.qa, b.id, { assigneeId: u.hr.id })).rejects.toMatchObject({ status: 403 });
    await respondComplaint(u.admin, a.id);
    await expect(startAction(u.qa, a.id)).rejects.toMatchObject({ status: 403 });
    await expect(resolveComplaint(u.qa, a.id)).rejects.toMatchObject({ status: 403 });
    expect((await prisma.complaint.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("OPEN");
  });

  it("cannot create, edit or delete any account", async () => {
    const u = await users();
    const base = { email: "qa.made@scms.local", password: "password123", designation: "Site Supervisor", siteId: u.supZahoor.siteId };
    await expect(createUser(u.qa, base)).rejects.toMatchObject({ status: 403 });
    await expect(listUsers(u.qa)).rejects.toMatchObject({ status: 403 });
    await expect(updateUser(u.qa, u.supZahoor.id, { email: "x@scms.local" })).rejects.toMatchObject({ status: 403 });
    await expect(deleteUser(u.qa, u.supZahoor.id)).rejects.toMatchObject({ status: 403 });
    await expect(setPasswordByAdmin(u.qa, u.supZahoor.id, "password-xyz-1")).rejects.toMatchObject({ status: 403 });
    // QA's own profile is theirs to edit, like the rest of the management team.
    expect((await updateOwnProfile(u.qa, { designation: "QA" })).designation).toBe("QA");
    // Admin can still reset or deactivate the QA account.
    await updateUser(u.admin, u.qa.id, { isActive: false });
  });

  it("writes in the Management Team group and chats one-to-one with anyone, and anyone with QA", async () => {
    const u = await users();
    await sendToChat(u.qa, "group:MANAGEMENT", { body: "Weekly QA check done" });
    expect((await getGroupChat(u.director, "MANAGEMENT")).messages.some((m) => m.body === "Weekly QA check done")).toBe(true);
    await expect(getGroupChat(u.qa, "ALL_STAFF")).rejects.toMatchObject({ status: 403 });
    for (const r of ["ADMIN", "GM", "HR", "SENIOR_MANAGER", "DIRECTOR", "SITE_SUPERVISOR"] as const) expect(canChatDirectly("QA", r)).toBe(true);
    await sendDirectMessage(u.qa, u.supZahoor.id, "Please share the stock photo");
    await sendDirectMessage(u.supZahoor, u.qa.id, "Sent");
    await sendDirectMessage(u.director, u.qa.id, "Thanks");
    const names = (await listDirectChats(u.qa)).map((d) => d.userId);
    expect(names).toEqual(expect.arrayContaining([u.supZahoor.id, u.director.id, u.admin.id]));
  });
});
