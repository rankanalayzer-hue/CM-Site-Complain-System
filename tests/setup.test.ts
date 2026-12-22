import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db";
import { verifyCredentials } from "../src/lib/auth";
import { createFirstAdmin } from "../src/lib/bootstrap";
import { importBundle, type Bundle } from "../src/lib/transfer";
import { createComplaint, resolveComplaint } from "../src/lib/complaints";
import { seed } from "../prisma/seed";
import { isPostgresTest } from "./db-url";
import { makeLegacy, resetDb, users } from "./helpers";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

async function emptyInstallation() {
  await prisma.pushJob.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.complaint.deleteMany();
  await prisma.session.deleteMany();
  await prisma.user.deleteMany();
  await prisma.counter.deleteMany();
}

describe("fresh production setup", () => {
  it("APP_ENV=production seeds the nine sites only, even with ALLOW_DEV_SEED set", async () => {
    await emptyInstallation();
    await prisma.site.deleteMany();
    const saved = { ...process.env };
    process.env.APP_ENV = "production";
    process.env.ALLOW_DEV_SEED = "true";
    try {
      await seed();
      await seed(); // idempotent
    } finally {
      process.env.APP_ENV = saved.APP_ENV;
      process.env.ALLOW_DEV_SEED = saved.ALLOW_DEV_SEED;
      if (saved.APP_ENV === undefined) delete process.env.APP_ENV;
      if (saved.ALLOW_DEV_SEED === undefined) delete process.env.ALLOW_DEV_SEED;
    }
    expect(await prisma.site.count()).toBe(9);
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.complaint.count()).toBe(0);
  });

  it("creates the first Admin with a one-time temporary password that must be changed", async () => {
    await emptyInstallation();
    const { user, tempPassword } = await createFirstAdmin({ name: "IT Admin", email: "IT.Admin@Company.example" });
    expect(user.email).toBe("it.admin@company.example");
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.role).toBe("ADMIN");
    expect(row.mustChangePassword).toBe(true);
    expect(row.tempPasswordExpiresAt!.getTime()).toBeGreaterThan(Date.now());
    expect(row.passwordHash).not.toContain(tempPassword);
    const signedIn = await verifyCredentials("it.admin@company.example", tempPassword);
    expect(signedIn?.mustChangePassword).toBe(true);
  });

  it("refuses a second first-Admin, dev addresses and an unseeded database", async () => {
    await emptyInstallation();
    await expect(createFirstAdmin({ name: "Dev", email: "admin@scms.local" })).rejects.toThrow(/real work e-mail/);
    await createFirstAdmin({ name: "IT Admin", email: "it@company.example" });
    await expect(createFirstAdmin({ name: "Other", email: "other@company.example" })).rejects.toThrow(/already exists/);
    await prisma.user.deleteMany();
    await prisma.site.deleteMany();
    await expect(createFirstAdmin({ name: "Xavier", email: "x@company.example" })).rejects.toThrow(/No sites/);
  });
});

describe("import of selected records", () => {
  const bundle = (): Bundle => ({
    format: "scms-bundle",
    version: 1,
    exportedAt: new Date().toISOString(),
    users: [
      { key: "u-sup", name: "Supervisor Zahoor Elahi", email: null, role: "SITE_SUPERVISOR", siteCode: "ZER" },
      { key: "u-gm", name: "Real GM", email: "real.gm@company.example", role: "GM", siteCode: null },
    ],
    complaints: [
      {
        reference: "CMP-2026-00041", siteCode: "ZER", title: "Printer ink has run out", category: "PRINTER_TONER",
        description: "No ink.", status: "OPEN", submittedAt: "2026-11-01T05:00:00.000Z", submittedByKey: "u-sup",
        resolvedAt: null, resolvedByKey: null, resolutionSeconds: null,
      },
      {
        reference: "CMP-2026-00042", siteCode: "ZER", title: "No drinking water available", category: "INTERNET_ELECTRICITY",
        description: "Dispenser empty.", status: "RESOLVED", submittedAt: "2026-11-02T05:00:00.000Z", submittedByKey: "u-sup",
        resolvedAt: "2026-11-02T06:30:00.000Z", resolvedByKey: "u-gm", resolutionSeconds: 5400,
      },
    ],
  });

  it("imports complaints with original references, timestamps and resolution; is idempotent", async () => {
    await emptyInstallation();
    const r1 = await importBundle(bundle());
    expect(r1.complaintsCreated).toEqual(["CMP-2026-00041", "CMP-2026-00042"]);
    expect(r1.usersCreated).toBe(2);
    const c = await prisma.complaint.findUniqueOrThrow({ where: { reference: "CMP-2026-00042" }, include: { resolvedBy: true, site: true } });
    expect(c.site.code).toBe("ZER");
    expect(c.submittedAt.toISOString()).toBe("2026-11-02T05:00:00.000Z");
    expect(c.resolutionSeconds).toBe(5400);
    expect(c.resolvedBy?.email).toBe("real.gm@company.example");
    // Imported people cannot sign in until an Admin activates them; dev accounts become placeholders.
    const people = await prisma.user.findMany();
    expect(people.every((u) => !u.isActive && u.mustChangePassword)).toBe(true);
    expect(people.some((u) => u.email.endsWith("@import.invalid") && u.name.endsWith("(imported)"))).toBe(true);
    // Second run: nothing changes.
    const r2 = await importBundle(bundle());
    expect(r2.complaintsCreated).toEqual([]);
    expect(r2.complaintsSkipped).toEqual(["CMP-2026-00041", "CMP-2026-00042"]);
    expect(await prisma.complaint.count()).toBe(2);
    expect(await prisma.user.count()).toBe(2);
  });

  it("never overwrites an existing complaint and keeps new references unique", async () => {
    const { supZahoor } = await users();
    const live = await createComplaint(supZahoor, { title: "Live record", category: "OTHER", description: "Details here." });
    const b = bundle();
    b.complaints[0].reference = live.reference; // collides with a live record
    const r = await importBundle(b);
    expect(r.complaintsSkipped).toEqual([live.reference]);
    expect((await prisma.complaint.findUniqueOrThrow({ where: { reference: live.reference } })).title).toBe("Live record");
    expect(r.countersRaised["complaint-2026"]).toBe(42);
    const next = await createComplaint(supZahoor, { title: "After import", category: "OTHER", description: "Details here." });
    expect(next.reference).toMatch(/-00043$/);
    await makeLegacy(next.id);
    await resolveComplaint(supZahoor, next.id);
  });

  it("matches real people by e-mail instead of duplicating them", async () => {
    const { admin } = await users();
    await prisma.user.create({
      data: { email: "real.gm@company.example", name: "Real GM", role: "GM", passwordHash: "x" },
    });
    const r = await importBundle(bundle());
    expect(r.usersMatched).toBe(1);
    expect(await prisma.user.count({ where: { email: "real.gm@company.example" } })).toBe(1);
    expect(admin).toBeTruthy();
  });

  it("dry run changes nothing; malformed bundles are rejected", async () => {
    const before = await prisma.complaint.count();
    const r = await importBundle(bundle(), { dryRun: true });
    expect(r.complaintsCreated).toHaveLength(2);
    expect(await prisma.complaint.count()).toBe(before);
    await expect(importBundle({ format: "other" })).rejects.toThrow();
    const bad = bundle();
    bad.complaints[1].resolutionSeconds = null;
    await expect(importBundle(bad)).rejects.toThrow(/resolution/);
  });
});

describe.skipIf(isPostgresTest())("SQLite export tool", () => {
  it("exports only the chosen records, read-only, with no secrets, and the bundle imports", async () => {
    const { supZahoor } = await users();
    const a = await createComplaint(supZahoor, { title: "Real record", category: "OTHER", description: "keep" });
    await createComplaint(supZahoor, { title: "[E2E 1] test record", category: "OTHER", description: "skip" });
    await makeLegacy(a.id);
    await resolveComplaint(supZahoor, a.id);
    const dbFile = path.resolve("prisma", "test.db");
    const before = new DatabaseSync(dbFile, { readOnly: true }).prepare("SELECT count(*) n FROM Complaint").get();
    const out = path.join(mkdtempSync(path.join(os.tmpdir(), "scms-export-")), "bundle.json");
    execFileSync(process.execPath, ["scripts/export-sqlite.mjs", "--db", dbFile, "--all-real", "--out", out], { encoding: "utf8" });
    const text = readFileSync(out, "utf8");
    const b = JSON.parse(text) as Bundle;
    expect(b.complaints.map((c) => c.title)).toEqual(["Real record"]);
    expect(b.complaints[0].status).toBe("RESOLVED");
    expect(text).not.toMatch(/passwordHash|\$2[aby]\$|scms_session|p256dh/);
    expect(b.users.every((u) => u.email === null)).toBe(true); // dev accounts
    const after = new DatabaseSync(dbFile, { readOnly: true }).prepare("SELECT count(*) n FROM Complaint").get();
    expect(after).toEqual(before);
    // Round trip into an empty installation.
    await emptyInstallation();
    const r = await importBundle(b);
    expect(r.complaintsCreated).toEqual([a.reference]);
    const imported = await prisma.complaint.findUniqueOrThrow({ where: { reference: a.reference } });
    expect(imported.resolutionSeconds).not.toBeNull();
  });
});
