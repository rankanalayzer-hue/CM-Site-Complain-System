/**
 * Seeds the nine sites (always) and DEVELOPMENT-ONLY users + example complaints.
 * Idempotent: safe to run repeatedly. Refuses to create dev users when NODE_ENV=production.
 */
import type { Role } from "@prisma/client";
import { prisma } from "../src/lib/db";
import { SITES } from "../src/lib/constants";
import { hashPassword, type SessionUser } from "../src/lib/auth";
import { createComplaint, resolveComplaint, respondComplaint } from "../src/lib/complaints";

export const DEV_USERS: { email: string; name: string; role: Role; siteCode?: string }[] = [
  { email: "admin@scms.local", name: "Dev Admin", role: "ADMIN" },
  { email: "senior.manager@scms.local", name: "Senior Manager", role: "SENIOR_MANAGER" },
  { email: "sir.sharjeel@scms.local", name: "Sir Sharjeel", role: "DIRECTOR" },
  { email: "gm@scms.local", name: "Dev GM", role: "GM" },
  { email: "hr@scms.local", name: "Dev HR", role: "HR" },
  { email: "qa@scms.local", name: "Dev QA", role: "QA" },
  { email: "sup.zahoor@scms.local", name: "Supervisor Zahoor Elahi", role: "SITE_SUPERVISOR", siteCode: "ZER" },
  { email: "sup.fortress@scms.local", name: "Supervisor Fortress", role: "SITE_SUPERVISOR", siteCode: "FST" },
  { email: "sup.qsg@scms.local", name: "Supervisor QS Galleria", role: "SITE_SUPERVISOR", siteCode: "QSG" },
];

async function toSessionUser(email: string): Promise<SessionUser> {
  const u = await prisma.user.findUniqueOrThrow({
    where: { email },
    select: {
      id: true, email: true, name: true, role: true, siteId: true, mustChangePassword: true,
      site: { select: { id: true, code: true, name: true, area: true, address: true } },
    },
  });
  return u;
}

export async function seed({ withExamples = true } = {}) {
  for (const s of SITES) {
    await prisma.site.upsert({
      where: { code: s.code },
      create: { ...s },
      update: { area: s.area, name: s.name, address: s.address },
    });
  }
  console.log(`Seeded ${SITES.length} sites.`);

  // A live installation (APP_ENV=production) only ever gets the nine sites: no shared-password
  // development accounts and no example complaints, whatever other variables say.
  if (process.env.APP_ENV === "production" || (process.env.NODE_ENV === "production" && process.env.ALLOW_DEV_SEED !== "true")) {
    console.log("Production: seeded sites only (no development users, no example complaints).");
    return;
  }

  const password = process.env.SEED_DEV_PASSWORD;
  if (!password || password.length < 8) throw new Error("Set SEED_DEV_PASSWORD (8+ chars) in .env to seed dev users.");
  const passwordHash = await hashPassword(password);
  for (const u of DEV_USERS) {
    const site = u.siteCode ? await prisma.site.findUniqueOrThrow({ where: { code: u.siteCode } }) : null;
    await prisma.user.upsert({
      where: { email: u.email },
      create: { email: u.email, name: u.name, role: u.role, siteId: site?.id ?? null, passwordHash },
      update: { name: u.name, role: u.role, siteId: site?.id ?? null, passwordHash, isActive: true, mustChangePassword: false, tempPasswordExpiresAt: null },
    });
  }
  console.log(`Seeded ${DEV_USERS.length} development users (password from SEED_DEV_PASSWORD).`);

  if (!withExamples || (await prisma.complaint.count()) > 0) return;

  const zahoor = await toSessionUser("sup.zahoor@scms.local");
  const fortress = await toSessionUser("sup.fortress@scms.local");
  const admin = await toSessionUser("admin@scms.local");

  await createComplaint(zahoor, {
    title: "Printer ink has run out",
    category: "PRINTER_TONER",
    description: "The office printer at the station has no ink left. Receipts and daily reports cannot be printed.",
  });
  await createComplaint(fortress, {
    title: "No drinking water available",
    category: "STOCK_SUPPLIES",
    supplyType: "HOUSEKEEPING",
    description: "The drinking water dispenser is empty and no replacement bottles were delivered today.",
  });

  // A resolved example so the Resolved views have data: Admin responded after 10 minutes, the supervisor marked it resolved 20 minutes later.
  const resolvedAt = new Date(Date.now() - 2 * 3600 * 1000);
  const respondedAt = new Date(resolvedAt.getTime() - 20 * 60 * 1000);
  const submittedAt = new Date(respondedAt.getTime() - 10 * 60 * 1000);
  const example = await createComplaint(
    fortress,
    {
      title: "Power out after generator failed",
      category: "POWER_OUTAGE",
      description: "Mains power is off and the standby generator would not start. Dispensers are down.",
    },
    { now: submittedAt },
  );
  await respondComplaint(admin, example.id, {}, { now: respondedAt });
  await resolveComplaint(fortress, example.id, { now: resolvedAt }); // the submitting supervisor confirms the fix
  console.log("Seeded 3 example complaints (2 open, 1 resolved).");
}

const isDirectRun = process.argv[1]?.replace(/\\/g, "/").endsWith("prisma/seed.ts");
if (isDirectRun) {
  seed()
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(() => prisma.$disconnect());
}
