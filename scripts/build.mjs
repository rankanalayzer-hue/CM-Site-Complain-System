// npm run build
//
// - Local (SQLite DATABASE_URL, or none): prisma generate + next build, as always.
// - Hosted (PostgreSQL DATABASE_URL, e.g. Hostinger + Supabase): also applies the PostgreSQL
//   migrations, seeds the nine sites and creates the accounts listed in SETUP_ACCOUNTS.
//   Hosts such as Hostinger web hosting have no shell for npm, so this all happens in the build.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = (...p) => path.join(root, "node_modules", ...p);
const prisma = bin("prisma", "build", "index.js");
const tsx = bin("tsx", "dist", "cli.mjs");

function run(label, args) {
  console.log(`\n> ${label}`);
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`\nBuild stopped: "${label}" failed.`);
    process.exit(r.status ?? 1);
  }
}

if (/^postgres(ql)?:\/\//.test(process.env.DATABASE_URL ?? "")) {
  const schema = path.join("prisma", "postgres", "schema.prisma");
  run("check hosting settings", [tsx, "scripts/hosting-setup.ts", "--check"]);
  run("check PostgreSQL schema", ["scripts/make-postgres-schema.mjs", "--check"]);
  run("prisma generate (PostgreSQL)", [prisma, "generate", "--schema", schema]);
  run("apply database migrations", [prisma, "migrate", "deploy", "--schema", schema]);
  run("sites and first accounts", [tsx, "scripts/hosting-setup.ts"]);
} else {
  run("prisma generate", [prisma, "generate"]);
}
run("next build", [bin("next", "dist", "bin", "next"), "build"]);
