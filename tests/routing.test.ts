import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db";
import {
  assignComplaint,
  complaintPermissions,
  complaintTimeline,
  createComplaint,
  getComplaintForUser,
  listComplaints,
  resolveComplaint,
  respondComplaint,
  runEscalations,
  startAction,
  stopAction,
} from "../src/lib/complaints";
import { listNotifications, unreadCount } from "../src/lib/notifications";
import { personReport, reportRange } from "../src/lib/reports";
import { resetDb, users } from "./helpers";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const t0 = new Date("2026-12-10T05:00:00Z"); // 10:00 PKT
const after = (min: number) => new Date(t0.getTime() + min * 60_000);
const make = (category: string, extra: Record<string, unknown> = {}) => ({
  title: `Issue ${category}`,
  category,
  description: "Details of the issue.",
  ...extra,
});
const reload = (id: string) => prisma.complaint.findUniqueOrThrow({ where: { id } });

describe("categories, severity and first recipients", () => {
  it("severity comes from the category (Printer and Stationery major, Housekeeping and Site Infrastructure minor, Site Safety major, Stickers critical)", async () => {
    const { supZahoor } = await users();
    const cases: [Record<string, unknown>, string | null][] = [
      [make("INTERNET_ELECTRICITY"), "CRITICAL"],
      [make("GATEWAY_SOFTWARE"), "CRITICAL"],
      [make("POWER_OUTAGE"), "CRITICAL"],
      [make("TESTING_EQUIPMENT"), "CRITICAL"],
      [make("PRINTER_TONER"), "MAJOR"],
      [make("STOCK_SUPPLIES", { supplyType: "STATIONERY" }), "MAJOR"],
      [make("STOCK_SUPPLIES", { supplyType: "HOUSEKEEPING" }), "MINOR"],
      [make("SITE_INFRASTRUCTURE"), "MINOR"],
      [make("SITE_SAFETY"), "MAJOR"],
      [make("STICKERS"), "CRITICAL"],
      [make("OTHER"), null],
    ];
    for (const [input, sev] of cases) {
      const c = await createComplaint(supZahoor, input, { now: t0 });
      expect(c.severity).toBe(sev);
      expect(c.stage).toBe("FIRST");
      expect(c.routed).toBe(true);
    }
    await expect(createComplaint(supZahoor, make("STOCK_SUPPLIES"))).rejects.toMatchObject({ status: 400 });
    await expect(createComplaint(supZahoor, make("EQUIPMENT"))).rejects.toMatchObject({ status: 400 }); // old category
  });

  it("Internet/Electricity, Power, Printer and Stock go to the Senior Manager and Admin only", async () => {
    const u = await users();
    for (const cat of ["INTERNET_ELECTRICITY", "POWER_OUTAGE", "PRINTER_TONER"]) await createComplaint(u.supZahoor, make(cat));
    await createComplaint(u.supZahoor, make("STOCK_SUPPLIES", { supplyType: "STATIONERY" }));
    expect(await unreadCount(u.sm)).toBe(4);
    expect(await unreadCount(u.admin)).toBe(4);
    for (const x of [u.gm, u.hr, u.director]) {
      expect(await unreadCount(x)).toBe(0);
      expect((await listComplaints(x)).total).toBe(0);
    }
  });

  it("Gateway, Testing Equipment, Site Infrastructure, Site Safety, Stickers and Other notify only the Senior Manager", async () => {
    const u = await users();
    for (const cat of ["GATEWAY_SOFTWARE", "TESTING_EQUIPMENT", "SITE_INFRASTRUCTURE", "SITE_SAFETY", "STICKERS", "OTHER"])
      await createComplaint(u.supZahoor, make(cat));
    expect(await unreadCount(u.sm)).toBe(6);
    for (const x of [u.admin, u.gm, u.hr, u.director]) expect(await unreadCount(x)).toBe(0);
    // Admin still sees every complaint in the lists; GM and HR do not.
    expect((await listComplaints(u.admin)).total).toBe(6);
    expect((await listComplaints(u.gm)).total).toBe(0);
  });
});

describe("respond", () => {
  it("time limits: Critical 20 min / 30 min, Major 60 min / 4 h, Minor 90 min / 24 h", async () => {
    const u = await users();
    for (const [cat, extra, respondMin, resolveMin] of [
      ["POWER_OUTAGE", {}, 20, 30],
      ["PRINTER_TONER", {}, 60, 240],
      ["STOCK_SUPPLIES", { supplyType: "HOUSEKEEPING" }, 90, 24 * 60],
    ] as const) {
      const c = await createComplaint(u.supZahoor, make(cat, extra), { now: t0 });
      expect(c.deadlineAt!.getTime()).toBe(after(respondMin).getTime());
      const r = await respondComplaint(u.admin, c.id, {}, { now: after(1) });
      expect(r.complaint.deadlineAt!.getTime()).toBe(after(1 + resolveMin).getTime());
    }
  });

  it("Stickers: Senior Manager first, then the GM, then Sir Sharjeel", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("STICKERS"), { now: t0 });
    expect(c.severity).toBe("CRITICAL");
    expect(await unreadCount(u.admin)).toBe(0);
    expect(await runEscalations(after(20))).toBe(1);
    expect((await reload(c.id)).stage).toBe("GM");
    expect(await runEscalations(after(40))).toBe(1);
    expect((await reload(c.id)).stage).toBe("DIRECTOR");
  });

  it("the first of the group to respond takes it; the other cannot respond", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("POWER_OUTAGE"), { now: t0 });
    expect(c.deadlineAt!.getTime()).toBe(after(20).getTime()); // Critical: respond in 20 minutes
    const r = await respondComplaint(u.admin, c.id, { remark: "Sending toner" }, { now: after(4) });
    expect(r.complaint.respondedById).toBe(u.admin.id);
    expect(r.complaint.responseSeconds).toBe(240);
    expect(r.complaint.assignedToId).toBe(u.admin.id);
    expect(r.complaint.deadlineAt!.getTime()).toBe(after(4 + 30).getTime()); // resolve clock starts at Respond
    await expect(respondComplaint(u.sm, c.id, {}, { now: after(5) })).rejects.toMatchObject({ status: 409 });
    await expect(resolveComplaint(u.admin, c.id)).rejects.toMatchObject({ status: 403 }); // only the supervisor resolves
    // GM and HR cannot respond to what is not with them.
    await expect(respondComplaint(u.gm, c.id)).rejects.toMatchObject({ status: 404 });
  });

  it("concurrent responses produce one winner", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("POWER_OUTAGE"));
    const out = await Promise.allSettled([respondComplaint(u.admin, c.id), respondComplaint(u.sm, c.id)]);
    expect(out.filter((o) => o.status === "fulfilled" && !o.value.alreadyResponded)).toHaveLength(1);
    const saved = await reload(c.id);
    expect([u.admin.id, u.sm.id]).toContain(saved.respondedById);
    expect(await prisma.complaintEvent.count({ where: { complaintId: c.id, kind: "RESPONDED" } })).toBe(1);
  });
});

describe("Senior Manager assignment", () => {
  it("assigns to HR: HR is notified only then, gets the full response time, and can respond", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("SITE_SAFETY"), { now: t0 });
    expect(await unreadCount(u.hr)).toBe(0);
    expect(await getComplaintForUser(u.hr, c.id)).toBeNull();
    // Admin cannot assign; only the Senior Manager can.
    await expect(assignComplaint(u.admin, c.id, { assigneeId: u.hr.id })).rejects.toMatchObject({ status: 403 });
    await expect(assignComplaint(u.sm, c.id, { assigneeId: u.supFortress.id })).rejects.toMatchObject({ status: 400 });

    const a = await assignComplaint(u.sm, c.id, { assigneeId: u.hr.id, remark: "Please check the canopy" }, { now: after(60) });
    expect(a.assignedToId).toBe(u.hr.id);
    expect(a.stage).toBe("FIRST");
    expect(a.deadlineAt!.getTime()).toBe(after(60 + 60).getTime()); // Major: 60 minutes from the assignment
    const [n] = await listNotifications(u.hr);
    expect(n.type).toBe("COMPLAINT_ASSIGNED");
    expect(n.message).toContain("Major");
    expect(await getComplaintForUser(u.hr, c.id)).not.toBeNull();
    // The Senior Manager no longer holds it.
    await expect(respondComplaint(u.sm, c.id)).rejects.toMatchObject({ status: 403 });
    await respondComplaint(u.hr, c.id, {}, { now: after(70) });
    await expect(resolveComplaint(u.hr, c.id)).rejects.toMatchObject({ status: 403 });
    const { complaint } = await resolveComplaint(u.supZahoor, c.id, { now: after(100) }, { remark: "Fixed" });
    expect(complaint.resolveSeconds).toBe(30 * 60);
    const tl = await complaintTimeline(c.id);
    expect(tl.entries.map((e) => e.kind)).toEqual(["ROUTED", "ASSIGNED", "RESPONDED", "RESOLVED"]);
    expect(tl.entries.find((e) => e.kind === "ASSIGNED")!.remark).toBe("Please check the canopy");
  });

  it("assignment is only for Gateway, Testing Equipment, Site Infrastructure and Other", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("PRINTER_TONER"));
    await expect(assignComplaint(u.sm, c.id, { assigneeId: u.hr.id })).rejects.toMatchObject({ status: 403 });
  });

  it("an Other complaint cannot be assigned until the severity is chosen", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("OTHER"), { now: t0 });
    expect(c.deadlineAt!.getTime()).toBe(after(120).getTime()); // 2 hours to classify it
    const full = (await getComplaintForUser(u.sm, c.id))!;
    expect(complaintPermissions(u.sm, full, null).respond).toBe(false); // no severity yet
    await expect(assignComplaint(u.sm, c.id, { assigneeId: u.admin.id })).rejects.toMatchObject({ status: 400 });
    await expect(respondComplaint(u.sm, c.id)).rejects.toMatchObject({ status: 400 });
    const a = await assignComplaint(u.sm, c.id, { assigneeId: u.admin.id, severity: "MINOR" }, { now: after(10) });
    expect(a.severity).toBe("MINOR");
    expect(a.deadlineAt!.getTime()).toBe(after(10 + 90).getTime()); // Minor: respond in 90 minutes
  });

  it("assigning to the GM puts it at the GM step, so the next move is to Sir Sharjeel", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("GATEWAY_SOFTWARE"), { now: t0 });
    await assignComplaint(u.sm, c.id, { assigneeId: u.gm.id }, { now: after(5) });
    expect((await reload(c.id)).stage).toBe("GM");
    expect(await runEscalations(after(5 + 20))).toBe(1);
    const moved = await reload(c.id);
    expect(moved.stage).toBe("DIRECTOR");
    expect(moved.deadlineAt).toBeNull();
    const [n] = await listNotifications(u.director);
    expect(n.type).toBe("COMPLAINT_ESCALATED");
    expect(n.message).toContain("Dev GM");
  });
});

describe("escalation", () => {
  it("Critical: no response in 20 min → GM; GM misses 20 min → Sir Sharjeel, with notices naming severity and previous holder", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("INTERNET_ELECTRICITY"), { now: t0 });
    expect(await runEscalations(after(19))).toBe(0);
    expect(await runEscalations(after(20))).toBe(1);
    let s = await reload(c.id);
    expect(s.stage).toBe("GM");
    expect(s.assignedToId).toBeNull();
    expect(s.deadlineAt!.getTime()).toBe(after(40).getTime()); // the GM gets the same 20 minutes again
    const [gmNotice] = await listNotifications(u.gm);
    expect(gmNotice.title).toContain("Critical");
    expect(gmNotice.message).toContain("Dev Admin (Admin), Senior Manager (Senior Manager)");
    expect(gmNotice.message).toContain("no response within 20 minutes");
    expect(await getComplaintForUser(u.gm, c.id)).not.toBeNull();
    // Running the sweep twice does not move it twice.
    expect(await runEscalations(after(21))).toBe(0);

    expect(await runEscalations(after(40))).toBe(1);
    s = await reload(c.id);
    expect(s.stage).toBe("DIRECTOR");
    expect(s.deadlineAt).toBeNull(); // last step
    const [dirNotice] = await listNotifications(u.director);
    expect(dirNotice.message).toContain("Dev GM");
    expect(await runEscalations(after(600))).toBe(0);

    // The GM keeps seeing it (it reached them), Sir Sharjeel responds; the supervisor resolves.
    expect(await getComplaintForUser(u.gm, c.id)).not.toBeNull();
    await respondComplaint(u.director, c.id, {}, { now: after(45) });
    await expect(resolveComplaint(u.director, c.id)).rejects.toMatchObject({ status: 403 });
    await resolveComplaint(u.supZahoor, c.id, { now: after(50) });
    expect(await getComplaintForUser(u.gm, c.id)).not.toBeNull();
  });

  it("missed resolve time: responded but not resolved in 30 min → GM; the supervisor then resolves it", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("POWER_OUTAGE"), { now: t0 });
    await respondComplaint(u.admin, c.id, {}, { now: after(5) });
    expect(await runEscalations(after(34))).toBe(0);
    expect(await runEscalations(after(35))).toBe(1);
    const s = await reload(c.id);
    expect(s.stage).toBe("GM");
    expect(s.deadlineAt!.getTime()).toBe(after(65).getTime()); // GM: 30 minutes to resolve
    const [n] = await listNotifications(u.gm);
    expect(n.message).toContain("Dev Admin");
    expect(n.message).toContain("not resolved within 30 minutes");
    await expect(resolveComplaint(u.gm, c.id)).rejects.toMatchObject({ status: 403 });
    const { complaint } = await resolveComplaint(u.supZahoor, c.id, { now: after(50) });
    expect(complaint.resolvedById).toBe(u.supZahoor.id);
  });

  it("an unclassified Other goes to the GM after 2 hours and waits for the GM to choose the severity", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("OTHER"), { now: t0 });
    expect(await runEscalations(after(120))).toBe(1);
    let s = await reload(c.id);
    expect(s.stage).toBe("GM");
    expect(s.deadlineAt).toBeNull();
    const [n] = await listNotifications(u.gm);
    expect(n.title).toContain("Unclassified");
    const full = (await getComplaintForUser(u.gm, c.id))!;
    expect(complaintPermissions(u.gm, full, null).chooseSeverity).toBe(true);
    await assignComplaint(u.gm, c.id, { severity: "MAJOR" }, { now: after(130) });
    s = await reload(c.id);
    expect(s.severity).toBe("MAJOR");
    expect(s.stage).toBe("GM");
    expect(s.assignedToId).toBe(u.gm.id);
    expect(s.deadlineAt!.getTime()).toBe(after(130 + 60).getTime());
  });

  it("skips the GM step when there is no active GM", async () => {
    const u = await users();
    await prisma.user.update({ where: { id: u.gm.id }, data: { isActive: false } });
    const c = await createComplaint(u.supZahoor, make("POWER_OUTAGE"), { now: t0 });
    await runEscalations(after(20));
    expect((await reload(c.id)).stage).toBe("DIRECTOR");
    expect(await unreadCount(u.director)).toBe(1);
  });

  it("resolved complaints never escalate", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("PRINTER_TONER"), { now: t0 });
    await respondComplaint(u.admin, c.id, {}, { now: after(1) });
    await resolveComplaint(u.supZahoor, c.id, { now: after(2) });
    expect(await runEscalations(after(5000))).toBe(0);
  });
});

describe("Start / Stop Action", () => {
  it("runs alongside the resolve clock; only the starter can stop it; Resolve stops a running action", async () => {
    const u = await users();
    const c = await createComplaint(u.supZahoor, make("PRINTER_TONER"), { now: t0 });
    await expect(startAction(u.admin, c.id)).rejects.toMatchObject({ status: 400 }); // respond first
    await respondComplaint(u.admin, c.id, {}, { now: after(1) });
    await expect(startAction(u.supZahoor, c.id)).rejects.toMatchObject({ status: 403 });
    await startAction(u.sm, c.id, { remark: "Calling vendor" }, { now: after(2) });
    await expect(startAction(u.admin, c.id)).rejects.toMatchObject({ status: 409 });
    await expect(stopAction(u.admin, c.id)).rejects.toMatchObject({ status: 403 });
    const a = await stopAction(u.sm, c.id, {}, { now: after(12) });
    expect(a.seconds).toBe(600);
    await startAction(u.admin, c.id, {}, { now: after(15) });
    await resolveComplaint(u.supZahoor, c.id, { now: after(20) });
    const tl = await complaintTimeline(c.id);
    expect(tl.actionSeconds).toBe(600 + 300);
    expect(tl.running).toBeNull();
    expect(tl.entries.find((e) => e.kind === "ACTION_STARTED")!.remark).toBe("Calling vendor");
  });
});

describe("reports", () => {
  it("counts per person: received, responded, resolved, missed and average times", async () => {
    const u = await users();
    const a = await createComplaint(u.supZahoor, make("PRINTER_TONER"), { now: t0 });
    await respondComplaint(u.admin, a.id, {}, { now: after(5) });
    await resolveComplaint(u.supZahoor, a.id, { now: after(25) }); // counts for Admin, who handled it
    const b = await createComplaint(u.supFortress, make("POWER_OUTAGE"), { now: t0 });
    await runEscalations(after(20)); // SM and Admin missed it; now with the GM
    await respondComplaint(u.gm, b.id, {}, { now: after(25) });

    const range = reportRange("2026-12-10", "2026-12-10");
    const rows = await personReport({ start: range.start, end: range.end });
    const row = (id: string) => rows.find((r) => r.id === id)!;
    expect(row(u.admin.id)).toMatchObject({ received: 2, responded: 1, resolved: 1, avgResponseSeconds: 300, avgResolveSeconds: 1200 });
    expect(row(u.sm.id)).toMatchObject({ received: 2, responded: 0, resolved: 0 });
    expect(row(u.gm.id)).toMatchObject({ received: 1, responded: 1, avgResponseSeconds: 300 });
    expect(row(u.hr.id)).toMatchObject({ received: 0, responded: 0 });
    // The day after has nothing.
    const next = reportRange("2026-12-11", "2026-12-11");
    expect((await personReport({ start: next.start, end: next.end })).every((r) => r.received === 0)).toBe(true);
  });
});
