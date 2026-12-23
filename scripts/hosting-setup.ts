/**
 * Part of a hosted `npm run build` (see scripts/build.mjs).
 *   --check   only validates the environment variables; does not touch the database
 *   (none)    seeds the nine sites and creates the accounts in SETUP_ACCOUNTS
 * Never prints passwords or the database address.
 */
import type { PrismaClient } from "@prisma/client";
import { hostingBuildProblems } from "../src/lib/prodcheck";

/**
 * Supabase can serve every table in "public" over its own web API. This app only uses its direct
 * connection, so row level security is switched on with no policies: that API then returns nothing.
 * The app connects as the tables' owner and is not affected. No-op on other PostgreSQL hosts.
 */
async function lockSupabaseApi(prisma: PrismaClient) {
  const [{ supabase }] = await prisma.$queryRaw<{ supabase: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AS supabase`;
  if (!supabase) return;
  const tables = await prisma.$queryRaw<{ name: string }[]>`SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname = 'public'`;
  for (const { name } of tables) await prisma.$executeRawUnsafe(`ALTER TABLE public.${name} ENABLE ROW LEVEL SECURITY`);
  console.log(`Supabase web API closed for ${tables.length} tables.`);
}

async function main() {
  const problems = hostingBuildProblems();
  if (problems.length) {
    console.error(`Fix these environment variables, then deploy again:\n - ${problems.join("\n - ")}`);
    process.exitCode = 1;
    return;
  }
  if (process.argv.includes("--check")) return console.log("Hosting settings look right.");

  const { prisma } = await import("../src/lib/db");
  try {
    const { seed } = await import("../prisma/seed");
    const { setupAccounts } = await import("../src/lib/bootstrap");
    await lockSupabaseApi(prisma);
    await seed();
    const r = await setupAccounts({ accounts: process.env.SETUP_ACCOUNTS, adminPassword: process.env.SETUP_ADMIN_PASSWORD });
    console.log(`Accounts: ${r.created} created, ${r.renewed} first password renewed, ${r.unchanged} already set up.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exitCode = 1;
});
