import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as cron } from "../src/app/api/cron/route";
import { verifyCredentials } from "../src/lib/auth";
import { parseSetupAccounts, setupAccounts } from "../src/lib/bootstrap";
import { chatFilesDir } from "../src/lib/chat-files";
import { createComplaint } from "../src/lib/complaints";
import { prisma } from "../src/lib/db";
import { isSameOrigin } from "../src/lib/http";
import { changeOwnPassword, resetPasswordWithTemp } from "../src/lib/passwords";
import { hostingBuildProblems } from "../src/lib/prodcheck";
import { asUser, resetDb, users } from "./helpers";

const ENV = ["CRON_SECRET", "APP_ENV", "APP_URL"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
beforeEach(resetDb);
afterEach(() => {
  for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});
afterAll(() => prisma.$disconnect());

describe("GET /api/cron", () => {
  const SECRET = "s".repeat(32);
  const call = (auth?: string) => cron(new NextRequest("http://x.test/api/cron", { headers: auth ? { authorization: auth } : {} }));

  it("is off without a long secret and refuses a wrong or missing key", async () => {
    delete process.env.CRON_SECRET;
    expect((await call("Bearer ")).status).toBe(404);
    process.env.CRON_SECRET = "short";
    expect((await call("Bearer short")).status).toBe(404);
    process.env.CRON_SECRET = SECRET;
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
  });

  it("moves an overdue complaint up exactly once, even when called twice at the same time", async () => {
    process.env.CRON_SECRET = SECRET;
    const { supZahoor } = await users();
    const c = await createComplaint(supZahoor, { title: "Printer ink", category: "PRINTER_TONER", description: "No ink left in the printer." });
    await prisma.complaint.update({ where: { id: c.id }, data: { deadlineAt: new Date(Date.now() - 1000) } });
    const res = await Promise.all([call(`Bearer ${SECRET}`), call(`Bearer ${SECRET}`)]);
    const bodies = await Promise.all(res.map((r) => r.json()));
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect(bodies.reduce((n, b) => n + b.escalated, 0)).toBe(1);
    expect((await prisma.complaint.findUniqueOrThrow({ where: { id: c.id } })).stage).toBe("GM");
  });
});

describe("SETUP_ACCOUNTS", () => {
  const accounts = "ADMIN|Nadia|Nadia@Company.example|Admin; QA|Maryam|qa@company.example|";
  const adminPassword = "first-admin-pass";

  it("rejects bad entries", () => {
    expect(() => parseSetupAccounts("SITE_SUPERVISOR|Some One|a@company.example|x")).toThrow(/role/);
    expect(() => parseSetupAccounts("GM|Some One|nope|x")).toThrow(/e-mail/);
    expect(() => parseSetupAccounts("GM|Dev|gm@scms.local|x")).toThrow(/real work/);
    expect(() => parseSetupAccounts("GM|One|a@c.example|x;HR|Two|A@c.example|x")).toThrow(/twice/);
    expect(parseSetupAccounts(undefined)).toEqual([]);
  });

  it("creates accounts once; the Admin signs in and hands out the other passwords", async () => {
    await expect(setupAccounts({ accounts })).rejects.toThrow(/SETUP_ADMIN_PASSWORD/);
    expect(await setupAccounts({ accounts, adminPassword })).toEqual({ created: 2, renewed: 0, unchanged: 0 });
    expect((await verifyCredentials("nadia@company.example", adminPassword))?.mustChangePassword).toBe(true);
    expect((await prisma.user.findUniqueOrThrow({ where: { email: "qa@company.example" } })).designation).toBe("QA");

    // Not signed in yet: a redeploy renews the first password.
    await prisma.user.update({ where: { email: "nadia@company.example" }, data: { tempPasswordExpiresAt: new Date(0) } });
    expect(await setupAccounts({ accounts, adminPassword })).toEqual({ created: 0, renewed: 1, unchanged: 1 });

    const admin = await asUser("nadia@company.example");
    await changeOwnPassword(admin, undefined, { currentPassword: adminPassword, newPassword: "nadia-own-pass-1", confirmPassword: "nadia-own-pass-1" });
    const qa = await asUser("qa@company.example");
    const { tempPassword } = await resetPasswordWithTemp({ ...admin, mustChangePassword: false }, qa.id);
    expect(await verifyCredentials("qa@company.example", tempPassword)).toBeTruthy();

    // Later deploys change nothing, also after somebody changed their e-mail.
    await prisma.user.update({ where: { id: qa.id }, data: { email: "new.qa@company.example" } });
    const before = await prisma.user.count();
    expect(await setupAccounts({ accounts, adminPassword })).toEqual({ created: 0, renewed: 0, unchanged: 2 });
    expect(await prisma.user.count()).toBe(before);
    expect(await verifyCredentials("nadia@company.example", "nadia-own-pass-1")).toBeTruthy();
  });
});

describe("hosting settings", () => {
  const good = {
    APP_ENV: "production", DATABASE_URL: "postgresql://u:p@aws-0-ap-south-1.pooler.supabase.com:5432/postgres", COOKIE_SECURE: "true",
    APP_URL: "https://site.example", VAPID_PUBLIC_KEY: "a", VAPID_PRIVATE_KEY: "b", VAPID_SUBJECT: "https://site.example",
  };
  it("explains wrong values and accepts right ones", () => {
    expect(hostingBuildProblems(good)).toEqual([]);
    expect(hostingBuildProblems({ ...good, DATABASE_URL: good.DATABASE_URL.replace("5432", "6543") }).join()).toMatch(/Session pooler/);
    expect(hostingBuildProblems({ ...good, DATABASE_URL: "postgresql://u:[YOUR-PASSWORD]@h/db" }).join()).toMatch(/YOUR-PASSWORD/);
    expect(hostingBuildProblems({ ...good, APP_ENV: undefined }).join()).toMatch(/APP_ENV/);
  });

  it("keeps chat files outside Hostinger's per-deploy folders", () => {
    expect(chatFilesDir("/home/u1/domains/site.example/hbuilds/versions/42/nodejs", undefined)).toBe(path.join("/home/u1/domains/site.example", "chat-files"));
    expect(chatFilesDir(path.resolve("app"), undefined)).toBe(path.resolve("app", "storage", "chat-files"));
    expect(chatFilesDir("/any", path.resolve("files"))).toBe(path.resolve("files"));
  });

  it("accepts the public address behind a proxy that rewrites Host, and nothing else", () => {
    const post = (origin: string) => isSameOrigin(new NextRequest("http://127.0.0.1/api/x", { method: "POST", headers: { origin, host: "127.0.0.1" } }));
    expect(post("https://site.example")).toBe(false);
    process.env.APP_ENV = "production";
    process.env.APP_URL = "https://site.example";
    expect(post("https://site.example")).toBe(true);
    expect(post("https://evil.example")).toBe(false);
  });
});
