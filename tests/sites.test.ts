import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db";
import { createComplaint } from "../src/lib/complaints";
import { findOrCreateSite, listSites } from "../src/lib/sites";
import { createUser, deleteUser, updateUser } from "../src/lib/users";
import { asUser, resetDb, users } from "./helpers";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const base = { password: "password123", designation: "Site Supervisor" };
const names = async () => (await listSites()).map((s) => s.name);

describe("sites typed on the account form", () => {
  it("adds a new site, reuses an existing one, and lists only sites with accounts or complaints", async () => {
    const { hr } = await users();
    expect(await names()).toEqual(["Fortress Stadium", "QS Galleria", "Zahoor Elahi Road"]);

    const a = await createUser(hr, { ...base, email: "a@scms.local", siteName: "  Model   Town Pump " });
    expect(a).toMatchObject({ name: "Site Supervisor – Model Town Pump", site: { name: "Model Town Pump" } });
    const b = await createUser(hr, { ...base, email: "b@scms.local", siteName: "model town PUMP" });
    expect(b.siteId).toBe(a.siteId);
    // One of the nine prepared sites keeps its area and address.
    const c = await createUser(hr, { ...base, email: "c@scms.local", siteName: "bank stop" });
    expect(await prisma.site.findUnique({ where: { id: c.siteId! } })).toMatchObject({ code: "BKS", area: "Ferozepur Road" });
    expect(await names()).toEqual(["Bank Stop", "Fortress Stadium", "Model Town Pump", "QS Galleria", "Zahoor Elahi Road"]);

    await deleteUser(hr, c.id);
    expect(await names()).not.toContain("Bank Stop");
    await createComplaint(await asUser("a@scms.local"), { title: "Printer ink", category: "PRINTER_TONER", description: "No ink left in the printer." });
    await deleteUser(hr, a.id);
    await deleteUser(hr, b.id);
    expect(await names()).toContain("Model Town Pump"); // has history
  });

  it("supports 18 and more sites and gives each its own code", async () => {
    for (let i = 1; i <= 15; i++) await createUser(await asUser("gm@scms.local"), { ...base, email: `n${i}@scms.local`, siteName: `New Site ${String.fromCharCode(64 + i)}` });
    expect(await names()).toHaveLength(18);
    const same = await Promise.all([1, 2, 3].map(() => findOrCreateSite("Same Moment")));
    expect(new Set(same.map((s) => s.id)).size).toBe(1);
  });

  it("does not add a site when the account is refused", async () => {
    const { gm } = await users();
    const before = await prisma.site.count();
    await expect(createUser(gm, { ...base, email: "gm@scms.local", siteName: "Ghost" })).rejects.toThrow(/already exists/);
    await expect(createUser(gm, { ...base, email: "x@scms.local", siteName: " " })).rejects.toThrow(/Site name/);
    expect(await prisma.site.count()).toBe(before);
  });

  it("editing the site moves the supervisor and updates an automatic name only", async () => {
    const { gm, supZahoor } = await users();
    const a = await createUser(gm, { ...base, email: "a@scms.local", siteName: "Typo Sitte" });
    expect(await updateUser(gm, a.id, { siteName: "Typo Site" })).toMatchObject({ name: "Site Supervisor – Typo Site", site: { name: "Typo Site" } });
    expect(await updateUser(gm, supZahoor.id, { siteName: "Typo Site" })).toMatchObject({ name: "Supervisor Zahoor Elahi" });
    expect(await names()).not.toContain("Typo Sitte");
  });
});
