// Local rehearsal of the hosted setup on an ISOLATED PostgreSQL + HTTPS stack (Docker).
// Nothing is deployed and nothing is purchased. dev.db is only ever opened read-only (export).
//
//   node scripts/rehearsal.mjs            build image, run every check, then remove the stack
//   node scripts/rehearsal.mjs --keep     leave the stack running at https://localhost:8443
//
// Uses compose project "scms-rehearsal" on 127.0.0.1:55432 (Postgres) and 127.0.0.1:8443 (HTTPS).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import webpush from "web-push";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const keep = process.argv.includes("--keep");
const HTTPS_BASE = "https://localhost:8443";
const secretsDir = path.join(root, "deploy", "rehearsal", ".secrets");
mkdirSync(secretsDir, { recursive: true });

// Throwaway secrets for this run only (git-ignored, never printed).
const dbPassword = randomBytes(18).toString("base64url");
const vapid = webpush.generateVAPIDKeys();
writeFileSync(
  path.join(secretsDir, "app.env"),
  [
    `VAPID_PUBLIC_KEY=${vapid.publicKey}`,
    `VAPID_PRIVATE_KEY=${vapid.privateKey}`,
    "VAPID_SUBJECT=mailto:it@scms-rehearsal.test",
    "SESSION_TTL_HOURS=12",
  ].join("\n") + "\n",
);
const env = { ...process.env, SCMS_DB_PASSWORD: dbPassword };
const compose = (args, opts = {}) =>
  spawnSync("docker", ["compose", "-f", "docker-compose.rehearsal.yml", ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: opts.inherit ? "inherit" : "pipe",
    input: opts.input,
  });
const must = (r, what) => {
  if (r.status !== 0) {
    console.error(`${what} failed:\n${r.stdout ?? ""}${r.stderr ?? ""}`);
    throw new Error(what);
  }
  return r;
};

let passed = 0;
const failures = [];
function check(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL  ${name} ${detail}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** HTTPS request to the Caddy proxy (internal CA, so certificate checks are skipped for this local test only). */
function req(p, { method = "GET", body, cookie, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : undefined;
    const r = https.request(
      `${HTTPS_BASE}${p}`,
      {
        method,
        rejectUnauthorized: false,
        headers: {
          ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...headers,
        },
      },
      (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    r.on("error", reject);
    if (data) r.write(data);
    r.end();
  });
}
const psql = (sql, db = "scms") =>
  must(compose(["exec", "-T", "db", "psql", "-U", "scms", "-d", db, "-tAc", sql]), `psql ${sql}`).stdout.trim();

async function main() {
  console.log("1. Build the production image (PostgreSQL schema)");
  must(spawnSync("docker", ["build", "-t", "scms-app:rehearsal", "."], { cwd: root, stdio: "inherit" }), "docker build");

  console.log("\n2. Start PostgreSQL, migrations + production seed, web, worker, HTTPS proxy");
  compose(["down", "-v", "--remove-orphans"]);
  must(compose(["up", "-d", "--wait", "db", "setup", "web", "worker", "proxy"], { inherit: true }), "compose up");
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    up = await req("/login").then((r) => r.status === 200, () => false);
    if (!up) await sleep(1000);
  }
  check("app answers over HTTPS through the proxy", up);

  console.log("\n3. Fresh production database");
  check("nine sites seeded", psql(`SELECT count(*) FROM "Site"`) === "9");
  check("no users, no complaints, no dev accounts", psql(`SELECT count(*) FROM "User"`) === "0" && psql(`SELECT count(*) FROM "Complaint"`) === "0");
  check("timestamps stored as timestamptz",
    psql(`SELECT data_type FROM information_schema.columns WHERE table_name='Complaint' AND column_name='submittedAt'`) === "timestamp with time zone");
  const devLogin = await req("/api/auth/login", { method: "POST", body: { email: "admin@scms.local", password: "anything-at-all" } });
  check("development accounts cannot sign in", devLogin.status === 401);

  console.log("\n4. Secure first-Admin creation");
  const ca = compose(["exec", "-T", "web", "node", "node_modules/tsx/dist/cli.mjs", "scripts/create-admin.ts", "--name", "Rehearsal Admin", "--email", "it.admin@scms-rehearsal.test"]);
  const temp = ca.stdout.match(/^\s{4}(\S{4}-\S{4}-\S{4})\s*$/m)?.[1];
  check("create-admin prints a one-time temporary password", ca.status === 0 && Boolean(temp), ca.stderr);
  const again = compose(["exec", "-T", "web", "node", "node_modules/tsx/dist/cli.mjs", "scripts/create-admin.ts", "--name", "Second", "--email", "second@scms-rehearsal.test"]);
  check("a second first-Admin is refused", again.status !== 0 && /already exists/.test(again.stderr));
  const logs = compose(["logs", "web", "worker", "setup"]).stdout;
  check("temporary password does not appear in container logs", temp && !logs.includes(temp));

  const login = await req("/api/auth/login", { method: "POST", body: { email: "it.admin@scms-rehearsal.test", password: temp } });
  const setCookie = String(login.headers["set-cookie"] ?? "");
  check("Admin signs in over HTTPS", login.status === 200, login.text);
  check("session cookie is Secure, HttpOnly, SameSite", /Secure/i.test(setCookie) && /HttpOnly/i.test(setCookie) && /SameSite=Lax/i.test(setCookie), setCookie);
  let cookie = setCookie.split(";")[0];
  check("temporary password forces a change first", login.json?.redirectTo === "/account/password");
  const newPw = randomBytes(12).toString("base64url");
  const chg = await req("/api/account/password", { method: "POST", cookie, body: { currentPassword: temp, newPassword: newPw, confirmPassword: newPw } });
  check("Admin chooses a new password", chg.status === 200, chg.text);
  cookie = String(chg.headers["set-cookie"] ?? "").split(";")[0] || cookie;

  console.log("\n5. Core flow on PostgreSQL behind HTTPS");
  const sites = (await req("/api/sites", { cookie })).json.sites;
  const zer = sites.find((s) => s.code === "ZER");
  const supPw = randomBytes(12).toString("base64url");
  const mk = await req("/api/admin/users", { method: "POST", cookie, body: { name: "Rehearsal Supervisor", email: "sup@scms-rehearsal.test", password: supPw, role: "SITE_SUPERVISOR", siteId: zer.id } });
  check("Admin creates a supervisor", mk.status === 201, mk.text);
  const supLogin = await req("/api/auth/login", { method: "POST", body: { email: "sup@scms-rehearsal.test", password: supPw } });
  let supCookie = String(supLogin.headers["set-cookie"]).split(";")[0];
  const supNew = randomBytes(12).toString("base64url");
  const supChg = await req("/api/account/password", { method: "POST", cookie: supCookie, body: { currentPassword: supPw, newPassword: supNew, confirmPassword: supNew } });
  supCookie = String(supChg.headers["set-cookie"] ?? "").split(";")[0] || supCookie;
  const c = (await req("/api/complaints", { method: "POST", cookie: supCookie, body: { title: "Printer ink has run out", category: "EQUIPMENT", description: "Rehearsal record." } })).json?.complaint;
  check("supervisor submits a complaint", Boolean(c?.reference), JSON.stringify(c));
  const found = (await req(`/api/complaints?status=all&q=PRINTER%20INK`, { cookie })).json;
  check("case-insensitive search works on PostgreSQL", found?.pagination?.total === 1 && found.complaints[0].reference === c.reference, JSON.stringify(found)?.slice(0, 200));
  const inbox = (await req("/api/notifications", { cookie })).json.notifications;
  check("Admin gets the in-app notification", inbox.some((n) => n.link === `/complaints/${c.id}`));
  const resolves = await Promise.all([1, 2, 3].map(() => req(`/api/complaints/${c.id}/resolve`, { method: "POST", cookie })));
  check("concurrent resolve: exactly one wins",
    resolves.every((r) => r.status === 200) && resolves.filter((r) => r.json?.alreadyResolved === false).length === 1,
    resolves.map((r) => `${r.status}/${r.json?.alreadyResolved}`).join(","));
  const page = await req(`/complaints/${c.id}`);
  check("complaint page is private when signed out", page.status === 307 && !page.text.includes("Printer"));
  const priv = await req(`/complaints/${c.id}`, { cookie });
  check("signed-in complaint page is not cacheable", /no-store/.test(priv.headers["cache-control"] ?? ""));
  check("security headers present over HTTPS", priv.headers["x-frame-options"] === "DENY" && /noindex/.test(priv.headers["x-robots-tag"] ?? ""));
  for (let i = 0; i < 5; i++) await req("/api/auth/login", { method: "POST", body: { email: "sup@scms-rehearsal.test", password: "wrong-password-x" } });
  const locked = await req("/api/auth/login", { method: "POST", body: { email: "sup@scms-rehearsal.test", password: supNew } });
  check("login throttling locks after 5 failures", locked.status === 429 && Number(locked.headers["retry-after"]) > 0);

  console.log("\n6. Push worker on PostgreSQL: heartbeat, crash restart, graceful stop");
  const push = async () => (await req("/api/admin/push", { cookie })).json;
  let st = await push();
  check("worker heartbeat visible to Admin", st?.worker?.healthy === true, JSON.stringify(st?.worker));
  const id0 = psql(`SELECT id FROM "WorkerHeartbeat" ORDER BY "lastSeenAt" DESC LIMIT 1`);
  // Simulated crash: SIGKILL the worker process (the bracket keeps pkill from matching anything else).
  compose(["exec", "-T", "worker", "pkill", "-9", "-f", "[c]li.mjs scripts/push-worker"]);
  let restarted = false;
  for (let i = 0; i < 30 && !restarted; i++) {
    await sleep(1000);
    restarted = psql(`SELECT count(*) FROM "WorkerHeartbeat" WHERE id <> '${id0}' AND "lastSeenAt" > now() - interval '10 seconds'`) !== "0";
  }
  check("crashed worker is restarted automatically (restart policy)", restarted);
  must(compose(["stop", "worker"]), "stop worker");
  const wlog = compose(["logs", "worker"]).stdout;
  check("SIGTERM stops the worker cleanly", /SIGTERM received/.test(wlog) && /stopped/.test(wlog));
  must(compose(["start", "worker"]), "start worker");

  console.log("\n7. Unsafe production configuration is refused at start-up");
  const bad = compose(["run", "--rm", "--no-deps", "-e", "COOKIE_SECURE=false", "-e", "APP_URL=http://example", "web"]);
  check("web refuses to start with insecure cookies / http URL", bad.status !== 0 && /COOKIE_SECURE/.test(bad.stdout + bad.stderr));

  console.log("\n8. Import selected records from the local SQLite database (read-only) into PostgreSQL");
  const tmp = mkdtempSync(path.join(os.tmpdir(), "scms-import-"));
  const ex = spawnSync(process.execPath, ["scripts/export-sqlite.mjs", "--all-real", "--out", path.join(tmp, "bundle.json")], { cwd: root, encoding: "utf8" });
  check("export from dev.db (read-only)", ex.status === 0, ex.stderr);
  const bundle = JSON.parse(readFileSync(path.join(tmp, "bundle.json"), "utf8"));
  check("export skips [E2E] / [UI test] records", bundle.complaints.every((x) => !/^\[(E2E|UI test|Push E2E)/.test(x.title)));
  const importUrl = `postgresql://scms:${dbPassword}@db:5432/scms_import_test?schema=public`;
  const runImport = (args) =>
    compose(["run", "--rm", "--no-deps", "-T", "-e", `DATABASE_URL=${importUrl}`, "-v", `${tmp}:/import:ro`, "--entrypoint", "sh", "setup", "-c", args]);
  must(runImport("npx prisma migrate deploy && node node_modules/tsx/dist/cli.mjs prisma/seed.ts"), "prepare import db");
  const i1 = runImport("node node_modules/tsx/dist/cli.mjs scripts/import-bundle.ts /import/bundle.json");
  const i2 = runImport("node node_modules/tsx/dist/cli.mjs scripts/import-bundle.ts /import/bundle.json");
  const n = bundle.complaints.length;
  check(`first import creates ${n} complaint(s)`, i1.status === 0 && i1.stdout.includes(`created: ${n}`), i1.stdout + i1.stderr);
  check("second import changes nothing (idempotent)", i2.status === 0 && i2.stdout.includes("created: 0") && i2.stdout.includes(`left unchanged): ${n}`), i2.stdout);
  check("imported people are inactive", psql(`SELECT count(*) FROM "User" WHERE "isActive"`, "scms_import_test") === "0");
  check("imported references and counter line up",
    Number(psql(`SELECT max(value) FROM "Counter"`, "scms_import_test")) >= Math.max(0, ...bundle.complaints.map((x) => Number(x.reference.slice(-5)))));

  console.log("\n9. Automated tests, HTTP E2E and push E2E against disposable PostgreSQL databases");
  const t = compose(["--profile", "tests", "run", "--rm", "-T", "tests", "sh", "-c",
    "npx vitest run && node scripts/e2e-server.mjs && node scripts/verify-push-e2e.mjs"], { inherit: true });
  check("vitest + HTTP E2E + push E2E pass on PostgreSQL", t.status === 0);
}

try {
  await main();
} catch (e) {
  failures.push(`crashed: ${e.message}`);
  console.error(e);
} finally {
  console.log(`\nRehearsal: ${passed} passed, ${failures.length} failed`);
  if (keep) console.log(`Stack left running at ${HTTPS_BASE} (docker compose -f docker-compose.rehearsal.yml down -v to remove)`);
  else compose(["down", "-v", "--remove-orphans"]);
  process.exit(failures.length ? 1 : 0);
}
