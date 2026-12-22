// Exports SELECTED complaints from a local SQLite database to a portable bundle (JSON).
// Opens the database READ-ONLY; nothing in it is changed.
//
//   node scripts/export-sqlite.mjs --list                          list complaints and whether they are test records
//   node scripts/export-sqlite.mjs --refs CMP-2026-00001,CMP-2026-00002 --out bundle.json
//   node scripts/export-sqlite.mjs --all-real --out bundle.json    every complaint not tagged [E2E]/[UI test]/[Push E2E]
//   options: --db prisma/dev.db (default)
//
// The bundle holds complaints and the names/roles of the people on them. No password hashes,
// sessions, notifications or push devices. Development accounts (@scms.local) are exported
// without their e-mail and become inactive placeholders on import.
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const dbPath = arg("--db") ?? "prisma/dev.db";
const db = new DatabaseSync(dbPath, { readOnly: true });
const TEST_TAG = /^\[(E2E|UI test|Push E2E)\b/;
const DEV_EMAIL = /@(scms\.local|import\.invalid)$/i;

const rows = db
  .prepare(
    `SELECT c.*, s.code AS siteCode FROM Complaint c JOIN Site s ON s.id = c.siteId ORDER BY c.reference`,
  )
  .all();

if (process.argv.includes("--list")) {
  for (const r of rows) console.log(`${r.reference}  ${TEST_TAG.test(r.title) ? "TEST " : "     "} ${r.status.padEnd(8)} ${r.title}`);
  process.exit(0);
}

const refs = arg("--refs")?.split(",").map((s) => s.trim()).filter(Boolean);
if (!refs && !process.argv.includes("--all-real")) {
  console.error("Choose records with --refs CMP-…,CMP-… or --all-real (see --list).");
  process.exit(2);
}
const picked = refs ? rows.filter((r) => refs.includes(r.reference)) : rows.filter((r) => !TEST_TAG.test(r.title));
if (refs) {
  const missing = refs.filter((x) => !rows.some((r) => r.reference === x));
  if (missing.length) {
    console.error(`Not found: ${missing.join(", ")}`);
    process.exit(2);
  }
}
const iso = (v) => (v === null || v === undefined ? null : new Date(typeof v === "number" ? v : Number.isNaN(Number(v)) ? v : Number(v)).toISOString());

const userIds = [...new Set(picked.flatMap((r) => [r.submittedById, r.resolvedById].filter(Boolean)))];
const users = userIds.map((id) => {
  const u = db.prepare(`SELECT u.id, u.name, u.email, u.role, s.code AS siteCode FROM User u LEFT JOIN Site s ON s.id = u.siteId WHERE u.id = ?`).get(id);
  return { key: u.id, name: u.name, email: DEV_EMAIL.test(u.email) ? null : u.email, role: u.role, siteCode: u.siteCode ?? null };
});

const bundle = {
  format: "scms-bundle",
  version: 1,
  exportedAt: new Date().toISOString(),
  users,
  complaints: picked.map((r) => ({
    reference: r.reference,
    siteCode: r.siteCode,
    title: r.title,
    category: r.category,
    description: r.description,
    status: r.status,
    submittedAt: iso(r.submittedAt),
    submittedByKey: r.submittedById,
    resolvedAt: iso(r.resolvedAt),
    resolvedByKey: r.resolvedById ?? null,
    resolutionSeconds: r.resolutionSeconds ?? null,
  })),
};
const out = arg("--out") ?? "bundle.json";
writeFileSync(out, JSON.stringify(bundle, null, 2));
console.log(`Exported ${bundle.complaints.length} complaint(s) and ${users.length} person record(s) to ${out}`);
for (const c of bundle.complaints) console.log(`  ${c.reference}  ${c.status}  ${c.title}`);
