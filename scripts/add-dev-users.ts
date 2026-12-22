/**
 * Adds any development users from prisma/seed.ts that are missing (e.g. the Senior Manager
 * and Director accounts added later). Existing users are not changed. The password comes from
 * SEED_DEV_PASSWORD and is never printed.
 */
import "dotenv/config";
import { prisma } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth";
import { DEV_USERS } from "../prisma/seed";

async function main() {
  if (process.env.APP_ENV === "production" || process.env.NODE_ENV === "production") throw new Error("Not for production.");
  const password = process.env.SEED_DEV_PASSWORD;
  if (!password || password.length < 8) throw new Error("Set SEED_DEV_PASSWORD (8+ chars) in .env.");
  const passwordHash = await hashPassword(password);
  for (const u of DEV_USERS) {
    if (await prisma.user.findUnique({ where: { email: u.email } })) continue;
    const site = u.siteCode ? await prisma.site.findUniqueOrThrow({ where: { code: u.siteCode } }) : null;
    await prisma.user.create({ data: { email: u.email, name: u.name, role: u.role, siteId: site?.id ?? null, passwordHash } });
    console.log(`Added ${u.email} (${u.role})`);
  }
}

main().finally(() => prisma.$disconnect());
