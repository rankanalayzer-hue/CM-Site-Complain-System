import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/db";
import { createSession, getUserBySessionToken, hashToken, verifyCredentials } from "../src/lib/auth";
import { changeOwnPassword, resetPasswordWithTemp } from "../src/lib/passwords";
import { createUser, updateUser } from "../src/lib/users";
import { lockedForSeconds, loginKeys, recordFailure, throttlePolicy } from "../src/lib/throttle";
import { POST as loginRoute } from "../src/app/api/auth/login/route";
import { resetDb, users } from "./helpers";

const SEED_PW = "test-password";

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());
afterAll(() => prisma.$disconnect());

function loginReq(email: string, password: string) {
  return loginRoute(
    new NextRequest("http://localhost:3100/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://localhost:3100", Host: "localhost:3100" },
      body: JSON.stringify({ email, password }),
    }),
  );
}

describe("Change Password (any signed-in user)", () => {
  it("requires the correct current password and a matching confirmation", async () => {
    const { gm } = await users();
    const bad = { currentPassword: "nope", newPassword: "brand-new-pass-1", confirmPassword: "brand-new-pass-1" };
    await expect(changeOwnPassword(gm, undefined, bad)).rejects.toMatchObject({ status: 400 });
    await expect(
      changeOwnPassword(gm, undefined, { currentPassword: SEED_PW, newPassword: "brand-new-pass-1", confirmPassword: "different-pass-1" }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/do not match/) });
    await expect(
      changeOwnPassword(gm, undefined, { currentPassword: SEED_PW, newPassword: "short", confirmPassword: "short" }),
    ).rejects.toMatchObject({ status: 400 });
    expect(await verifyCredentials(gm.email, SEED_PW)).not.toBeNull(); // unchanged
  });

  it("changes the password, keeps the current session and signs out other sessions", async () => {
    const { hr } = await users();
    const current = await createSession(hr.id);
    const other = await createSession(hr.id);
    await changeOwnPassword(hr, current.token, {
      currentPassword: SEED_PW, newPassword: "hr-new-password-2026", confirmPassword: "hr-new-password-2026",
    });
    expect(await verifyCredentials(hr.email, SEED_PW)).toBeNull();
    expect(await verifyCredentials(hr.email, "hr-new-password-2026")).not.toBeNull();
    expect(await getUserBySessionToken(current.token)).not.toBeNull();
    expect(await getUserBySessionToken(other.token)).toBeNull();
    const row = await prisma.user.findUniqueOrThrow({ where: { id: hr.id } });
    expect(row.passwordChangedAt).not.toBeNull();
  });

  it("locks the change form after 5 wrong current passwords", async () => {
    const { gm } = await users();
    const bad = { currentPassword: "wrong", newPassword: "brand-new-pass-1", confirmPassword: "brand-new-pass-1" };
    for (let i = 0; i < 5; i++) await expect(changeOwnPassword(gm, undefined, bad)).rejects.toMatchObject({ status: 400 });
    await expect(
      changeOwnPassword(gm, undefined, { ...bad, currentPassword: SEED_PW }),
    ).rejects.toMatchObject({ status: 429 });
  });
});

describe("Admin Reset Password", () => {
  it("issues a one-time temp password, forces a change, revokes sessions, and never logs the password", async () => {
    const { admin, supZahoor } = await users();
    const s1 = await createSession(supZahoor.id);
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));

    const { tempPassword, expiresAt } = await resetPasswordWithTemp(admin, supZahoor.id);

    expect(tempPassword).toMatch(/^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now() + 71 * 3600_000);
    for (const spy of spies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(tempPassword);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: supZahoor.id } });
    expect(row.passwordHash).not.toContain(tempPassword);
    expect(row.mustChangePassword).toBe(true);
    expect(await getUserBySessionToken(s1.token)).toBeNull(); // existing sessions invalidated
    expect(await verifyCredentials(supZahoor.email, SEED_PW)).toBeNull(); // old password gone
    const signedIn = await verifyCredentials(supZahoor.email, tempPassword);
    expect(signedIn?.mustChangePassword).toBe(true);

    // Setting a new password with the temp one clears the flag; the temp password stops working.
    const s2 = await createSession(supZahoor.id);
    await changeOwnPassword({ ...supZahoor, mustChangePassword: true }, s2.token, {
      currentPassword: tempPassword, newPassword: "zahoor-own-pass-1", confirmPassword: "zahoor-own-pass-1",
    });
    expect(await verifyCredentials(supZahoor.email, tempPassword)).toBeNull();
    expect((await verifyCredentials(supZahoor.email, "zahoor-own-pass-1"))?.mustChangePassword).toBe(false);
  });

  it("temp password expires if unused", async () => {
    const { admin, hr } = await users();
    const { tempPassword } = await resetPasswordWithTemp(admin, hr.id);
    await prisma.user.update({ where: { id: hr.id }, data: { tempPasswordExpiresAt: new Date(Date.now() - 1000) } });
    expect(await verifyCredentials(hr.email, tempPassword)).toBeNull();
  });

  it("management resets supervisors, only Admin resets management; nobody resets self; PATCH {password} uses the same routine", async () => {
    const { admin, gm, hr, supZahoor } = await users();
    await expect(resetPasswordWithTemp(gm, hr.id)).rejects.toMatchObject({ status: 404 });
    await expect(resetPasswordWithTemp(supZahoor, gm.id)).rejects.toMatchObject({ status: 403 });
    expect((await resetPasswordWithTemp(gm, supZahoor.id)).tempPassword).toMatch(/^.{4}-.{4}-.{4}$/);
    await expect(resetPasswordWithTemp(admin, admin.id)).rejects.toMatchObject({ status: 400 });
    const s = await createSession(gm.id);
    await updateUser(admin, gm.id, { password: "admin-chosen-pass-9" });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: gm.id } })).mustChangePassword).toBe(true);
    expect(await getUserBySessionToken(s.token)).toBeNull();
  });

  it("new supervisor accounts must change their initial password", async () => {
    const { admin, supZahoor } = await users();
    const u = await createUser(admin, { email: "newsup@scms.local", password: "initial-pass-1", designation: "Site Supervisor", siteId: supZahoor.siteId });
    expect(u.mustChangePassword).toBe(true);
  });

  it("reset clears an active login lockout for that user", async () => {
    const { admin, hr } = await users();
    for (let i = 0; i < 5; i++) await recordFailure(loginKeys(hr.email, null));
    expect(await lockedForSeconds(loginKeys(hr.email, null))).toBeGreaterThan(0);
    await resetPasswordWithTemp(admin, hr.id);
    expect(await lockedForSeconds(loginKeys(hr.email, null))).toBe(0);
  });
});

describe("login rate limiting", () => {
  it("policy defaults: 5 failures / 15 min window -> 15 min lockout", () => {
    expect(throttlePolicy()).toMatchObject({ maxFailures: 5, windowMs: 900_000, lockoutMs: 900_000, ipMaxFailures: 20 });
  });

  it("locks after 5 failures; even the right password is refused until the cooldown ends", async () => {
    const r: number[] = [];
    for (let i = 0; i < 5; i++) r.push((await loginReq("gm@scms.local", "wrong")).status);
    expect(r).toEqual([401, 401, 401, 401, 401]);
    const locked = await loginReq("gm@scms.local", SEED_PW);
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("Retry-After"))).toBeGreaterThan(800);
    const body = await locked.json();
    expect(body.error).toMatch(/Too many failed sign-in attempts/);
    expect(body.error).not.toMatch(/gm@|exist|password is/i);
    // Other accounts unaffected.
    expect((await loginReq("hr@scms.local", SEED_PW)).status).toBe(200);
    // After the cooldown the account works again.
    await prisma.authThrottle.updateMany({ data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect((await loginReq("gm@scms.local", SEED_PW)).status).toBe(200);
  });

  it("uses the same generic error for unknown e-mails, wrong passwords and deactivated users", async () => {
    const { admin, hr } = await users();
    await updateUser(admin, hr.id, { isActive: false });
    const msgs = await Promise.all(
      [["nobody@scms.local", "x"], ["gm@scms.local", "wrong"], ["hr@scms.local", SEED_PW]].map(async ([e, p]) => {
        const res = await loginReq(e, p);
        return [res.status, (await res.json()).error];
      }),
    );
    expect(new Set(msgs.map((m) => JSON.stringify(m))).size).toBe(1);
  });

  it("unknown e-mails are throttled too (no account enumeration via lockouts)", async () => {
    for (let i = 0; i < 5; i++) await loginReq("ghost@scms.local", "x");
    expect((await loginReq("ghost@scms.local", "x")).status).toBe(429);
  });

  it("successful sign-in resets the failure counter; failures outside the window do not accumulate", async () => {
    for (let i = 0; i < 4; i++) await loginReq("admin@scms.local", "wrong");
    expect((await loginReq("admin@scms.local", SEED_PW)).status).toBe(200);
    for (let i = 0; i < 4; i++) await loginReq("admin@scms.local", "wrong");
    expect((await loginReq("admin@scms.local", SEED_PW)).status).toBe(200); // still not locked

    const keys = loginKeys("x@scms.local", null);
    const t0 = new Date("2026-12-08T00:00:00Z");
    for (let i = 0; i < 4; i++) await recordFailure(keys, t0);
    await recordFailure(keys, new Date(t0.getTime() + 16 * 60_000)); // new window
    expect(await lockedForSeconds(keys, new Date(t0.getTime() + 16 * 60_000))).toBe(0);
  });

  it("concurrent failures are all counted", async () => {
    const keys = loginKeys("burst@scms.local", null);
    await Promise.all(Array.from({ length: 6 }, () => recordFailure(keys)));
    expect(await lockedForSeconds(keys)).toBeGreaterThan(0);
  });

  it("password hashes and session ids are not plaintext", async () => {
    const { gm } = await users();
    const { token } = await createSession(gm.id);
    expect(await prisma.session.findUnique({ where: { id: token } })).toBeNull();
    expect(await prisma.session.findUnique({ where: { id: hashToken(token) } })).not.toBeNull();
  });
});
