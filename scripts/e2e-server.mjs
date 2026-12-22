// Starts an ISOLATED copy of the app for end-to-end and browser acceptance tests.
// - Database: prisma/e2e.db (deleted and rebuilt from migrations + seed on every run). dev.db is never touched.
// - URL: http://127.0.0.1:3200 (separate host from localhost:3100, so browser cookies do not mix).
//
//   node scripts/e2e-server.mjs          rebuild e2e.db, start server, run scripts/verify-e2e.mjs, stop server
//   node scripts/e2e-server.mjs --keep   rebuild e2e.db and keep the server running (manual/browser testing)
//
// Requires a production build (npm run build).
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.E2E_PORT ?? "3200";
const BASE = `http://127.0.0.1:${PORT}`;
// E2E_DATABASE_URL may point at a FRESH disposable PostgreSQL database (rehearsal stack); its name must contain "e2e".
const DB_URL = process.env.E2E_DATABASE_URL ?? "file:./e2e.db";
if (!DB_URL.startsWith("file:") && !/\/[^/?]*e2e[^/?]*(\?|$)/.test(DB_URL)) throw new Error("E2E_DATABASE_URL must name a disposable *e2e* database");
const env = { ...process.env, DATABASE_URL: DB_URL, NODE_ENV: "production", ALLOW_DEV_SEED: "true" };
const keep = process.argv.includes("--keep");
const node = process.execPath;
const prismaCli = path.join(root, "node_modules", "prisma", "build", "index.js");
const nextCli = path.join(root, "node_modules", "next", "dist", "bin", "next");

function run(args, label) {
  const r = spawnSync(node, args, { cwd: root, env, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${label} failed (exit ${r.status})`);
}

if (DB_URL.startsWith("file:")) for (const f of ["e2e.db", "e2e.db-journal"]) rmSync(path.join(root, "prisma", f), { force: true });
run([prismaCli, "migrate", "deploy"], "migrate deploy (e2e.db)");
run([path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), "prisma/seed.ts"], "seed (e2e.db)");

const server = spawn(node, [nextCli, "start", "-p", PORT], { cwd: root, env, stdio: ["ignore", "pipe", "inherit"] });
server.stdout.on("data", (d) => process.stdout.write(`[e2e-server] ${d}`));
const stop = () => server.exitCode === null && server.kill();
process.on("SIGINT", () => (stop(), process.exit(130)));

let up = false;
for (let i = 0; i < 60 && !up; i++) {
  await new Promise((r) => setTimeout(r, 500));
  up = await fetch(`${BASE}/login`).then((r) => r.ok, () => false);
}
if (!up) {
  stop();
  throw new Error(`Isolated server did not start on ${BASE}`);
}
console.log(`\nIsolated test server ready at ${BASE} (database prisma/e2e.db)\n`);

if (keep) {
  console.log("Press Ctrl+C to stop.");
} else {
  const r = spawnSync(node, [path.join(root, "scripts", "verify-e2e.mjs")], {
    cwd: root,
    env: { ...process.env, BASE_URL: BASE },
    stdio: "inherit",
  });
  stop();
  process.exit(r.status ?? 1);
}
