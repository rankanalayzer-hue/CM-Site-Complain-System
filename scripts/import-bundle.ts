/**
 * Imports a bundle made by scripts/export-sqlite.mjs into the database in DATABASE_URL.
 *
 *   npx tsx scripts/import-bundle.ts <bundle.json> --dry-run    show what would change
 *   npx tsx scripts/import-bundle.ts <bundle.json>              import (safe to repeat)
 *
 * Existing complaints are never overwritten; see src/lib/transfer.ts for the rules.
 */
import { readFileSync } from "node:fs";
import { importBundle } from "../src/lib/transfer";
import { prisma } from "../src/lib/db";

async function main() {
  const file = process.argv.slice(2).find((a) => !a.startsWith("--"));
  if (!file) throw new Error("Usage: npx tsx scripts/import-bundle.ts <bundle.json> [--dry-run]");
  const dryRun = process.argv.includes("--dry-run");
  const target = (process.env.DATABASE_URL ?? "").replace(/\/\/[^@]*@/, "//***@");
  console.log(`${dryRun ? "DRY RUN against" : "Importing into"} ${target}`);
  const r = await importBundle(JSON.parse(readFileSync(file, "utf8")), { dryRun });
  console.log(`Complaints ${dryRun ? "to create" : "created"}: ${r.complaintsCreated.length} ${r.complaintsCreated.join(", ")}`);
  console.log(`Complaints already present (left unchanged): ${r.complaintsSkipped.length} ${r.complaintsSkipped.join(", ")}`);
  if (!dryRun) {
    console.log(`People matched by e-mail: ${r.usersMatched}; created as inactive: ${r.usersCreated}`);
    console.log(`Reference counters raised: ${JSON.stringify(r.countersRaised)}`);
  }
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
