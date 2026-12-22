import { prisma } from "./db";

/**
 * Failed-attempt throttling, stored in the database so it survives restarts
 * and applies to every server process.
 *
 * Policy (override with env vars, documented in README):
 * - Per account (e-mail as typed, normalised): LOGIN_MAX_FAILURES (default 5) failures
 *   within LOGIN_WINDOW_MINUTES (default 15) lock that e-mail for LOGIN_LOCKOUT_MINUTES (default 15).
 *   Applies to unknown e-mails too, so lockouts do not reveal which accounts exist.
 * - Per client IP (only when TRUST_PROXY=true supplies a trustworthy X-Forwarded-For):
 *   LOGIN_IP_MAX_FAILURES (default 20) failures in the same window lock that IP.
 * - Change Password: 5 wrong current-password attempts lock the change form for the same cooldown.
 * During a lockout even a correct password is refused. A successful sign-in clears the account counter;
 * an Admin password reset clears it too.
 */
const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

export function throttlePolicy() {
  return {
    maxFailures: num(process.env.LOGIN_MAX_FAILURES, 5),
    ipMaxFailures: num(process.env.LOGIN_IP_MAX_FAILURES, 20),
    windowMs: num(process.env.LOGIN_WINDOW_MINUTES, 15) * 60_000,
    lockoutMs: num(process.env.LOGIN_LOCKOUT_MINUTES, 15) * 60_000,
  };
}

export type ThrottleKey = { key: string; max: number };

export const loginKeys = (email: string, ip: string | null): ThrottleKey[] => {
  const p = throttlePolicy();
  const keys = [{ key: `login:email:${email.trim().toLowerCase()}`, max: p.maxFailures }];
  if (ip) keys.push({ key: `login:ip:${ip}`, max: p.ipMaxFailures });
  return keys;
};

export const passwordChangeKey = (userId: string): ThrottleKey => ({
  key: `pwchange:user:${userId}`,
  max: throttlePolicy().maxFailures,
});

/** Seconds until the longest active lock among `keys` ends, or 0 when not locked. */
export async function lockedForSeconds(keys: ThrottleKey[], now = new Date()): Promise<number> {
  const rows = await prisma.authThrottle.findMany({
    where: { key: { in: keys.map((k) => k.key) }, lockedUntil: { gt: now } },
    select: { lockedUntil: true },
  });
  const until = Math.max(0, ...rows.map((r) => r.lockedUntil!.getTime()));
  return until ? Math.ceil((until - now.getTime()) / 1000) : 0;
}

/**
 * Records one failure against each key; locks a key once it reaches its threshold inside the window.
 * Every step is a single atomic statement, so concurrent failures are never lost.
 */
export async function recordFailure(keys: ThrottleKey[], now = new Date()): Promise<void> {
  const { windowMs, lockoutMs } = throttlePolicy();
  for (const { key, max } of keys) {
    // 1. Make sure the row exists (a concurrent create may win; that is fine).
    try {
      await prisma.authThrottle.upsert({ where: { key }, create: { key, failures: 0, windowStart: now }, update: {} });
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002") throw e;
    }
    // 2. Start a new window if the old one has expired (conditional, so only one request resets it).
    await prisma.authThrottle.updateMany({
      where: { key, windowStart: { lte: new Date(now.getTime() - windowMs) } },
      data: { failures: 0, windowStart: now },
    });
    // 3. Count this failure atomically.
    const row = await prisma.authThrottle.update({ where: { key }, data: { failures: { increment: 1 } } });
    // 4. Lock once the threshold is reached, and give a fresh budget for after the lock.
    if (row.failures >= max) {
      await prisma.authThrottle.updateMany({
        where: { key, failures: { gte: max } },
        data: { lockedUntil: new Date(now.getTime() + lockoutMs), failures: 0, windowStart: now },
      });
    }
  }
}

export async function clearThrottle(keys: string[]): Promise<void> {
  await prisma.authThrottle.deleteMany({ where: { key: { in: keys } } });
}

/** Client IP for throttling, only when a trusted reverse proxy sets X-Forwarded-For. */
export function clientIp(headers: Headers): string | null {
  if (process.env.TRUST_PROXY !== "true") return null;
  const xff = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return xff || headers.get("x-real-ip") || null;
}
