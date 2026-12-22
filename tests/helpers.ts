import { prisma } from "../src/lib/db";
import { isPostgresTest } from "./db-url";
import type { SessionUser } from "../src/lib/auth";
import { seed } from "../prisma/seed";

export async function resetDb() {
  await prisma.chatThread.deleteMany();
  await prisma.pushJob.deleteMany();
  await prisma.pushSubscription.deleteMany();
  await prisma.workerHeartbeat.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.complaint.deleteMany();
  await prisma.session.deleteMany();
  await prisma.user.deleteMany();
  await prisma.counter.deleteMany();
  await prisma.authThrottle.deleteMany();
  await prisma.site.deleteMany();
  await seed({ withExamples: false });
}

/** Turns a complaint into one from before routing (no Respond step, any management user resolves). */
export async function makeLegacy(id: string) {
  await prisma.complaint.update({ where: { id }, data: { routed: false, severity: null, deadlineAt: null, stageStartedAt: null } });
  await prisma.complaintEvent.deleteMany({ where: { complaintId: id } });
}

export async function asUser(email: string): Promise<SessionUser> {
  return prisma.user.findUniqueOrThrow({
    where: { email },
    select: {
      id: true, email: true, name: true, role: true, siteId: true, mustChangePassword: true,
      site: { select: { id: true, code: true, name: true, area: true, address: true } },
    },
  });
}

export const users = async () => ({
  admin: await asUser("admin@scms.local"),
  gm: await asUser("gm@scms.local"),
  hr: await asUser("hr@scms.local"),
  sm: await asUser("senior.manager@scms.local"),
  director: await asUser("sir.sharjeel@scms.local"),
  qa: await asUser("qa@scms.local"),
  supZahoor: await asUser("sup.zahoor@scms.local"),
  supFortress: await asUser("sup.fortress@scms.local"),
});

/**
 * Makes every INSERT into `table` fail (to prove transactions roll back). Returns a cleanup function.
 * Works on SQLite and PostgreSQL.
 */
export async function failInsertsOn(table: string): Promise<() => Promise<void>> {
  const trigger = `scms_fail_${table.toLowerCase()}`;
  if (isPostgresTest()) {
    await prisma.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION scms_fail_insert() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$ LANGUAGE plpgsql`,
    );
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE INSERT ON "${table}" FOR EACH ROW EXECUTE FUNCTION scms_fail_insert()`);
    return async () => {
      await prisma.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON "${table}"`);
    };
  }
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE INSERT ON "${table}" BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
  return async () => {
    await prisma.$executeRawUnsafe(`DROP TRIGGER ${trigger};`);
  };
}
