// End-to-end Web Push verification against an ISOLATED server, database and mock push service.
//
//   npm run build            (once, after code changes)
//   npm run verify:push
//
// What it does:
// - Rebuilds prisma/e2e-push.db from migrations + seed (dev.db is never touched).
// - Starts a local HTTPS "push service" (self-signed cert, trusted only by this test via
//   PUSH_TEST_CA_FILE) that decrypts each Web Push message (RFC 8291 aes128gcm) with the
//   simulated browser's private key and verifies the VAPID signature (RFC 8292).
// - Starts the app (next start, port 3201) and the separate push worker (`scripts/push-worker.ts`).
// - Simulates phones for Admin, the Senior Manager, HR and a supervisor, submits complaints as a supervisor and checks
//   delivery, generic lock-screen text, retries, expired devices, sign-out, worker restart,
//   recipient isolation, return-to-complaint after sign-in and security headers.
import { spawn, spawnSync } from "node:child_process";
import {
  createECDH,
  createDecipheriv,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify as verifySig,
} from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import webpush from "web-push";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;
const PORT = process.env.PUSH_E2E_PORT ?? "3201";
const BASE = `http://127.0.0.1:${PORT}`;
const dotenv = Object.fromEntries(
  (existsSync(path.join(root, ".env")) ? readFileSync(path.join(root, ".env"), "utf8") : "")
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);
const PASSWORD = process.env.SEED_DEV_PASSWORD ?? dotenv.SEED_DEV_PASSWORD;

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
async function waitFor(fn, ms = 20000, step = 250) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step);
  }
}

// ---------- 1. Self-signed certificate for the mock push service ----------
const tmp = mkdtempSync(path.join(os.tmpdir(), "scms-push-e2e-"));
const keyFile = path.join(tmp, "key.pem");
const certFile = path.join(tmp, "cert.pem");
const ssl = spawnSync(
  "openssl",
  ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
   "-keyout", keyFile, "-out", certFile, "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"],
  { stdio: "pipe" },
);
if (ssl.status !== 0) {
  console.error("openssl is required for the mock push service:", ssl.stderr?.toString());
  process.exit(2);
}

// ---------- 2. Mock push service ----------
const devices = new Map(); // id -> { ecdh, auth, behaviour: [] , received: [] }
let vapidPublicKey = "";

function decryptAes128gcm(body, dev) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const uaPublic = dev.ecdh.getPublicKey();
  const ecdhSecret = dev.ecdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, dev.auth, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([d.update(ciphertext.subarray(0, ciphertext.length - 16)), d.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error("bad padding delimiter");
  return JSON.parse(padded.subarray(0, end).toString("utf8"));
}

function verifyVapid(header, audience) {
  const m = /^vapid t=([^,]+),\s*k=(.+)$/.exec(header ?? "");
  if (!m) return "missing vapid header";
  const [jwt, k] = [m[1], m[2].trim()];
  if (k !== vapidPublicKey) return "wrong VAPID public key";
  const [h, p, s] = jwt.split(".");
  const claims = JSON.parse(Buffer.from(p, "base64url").toString());
  if (claims.aud !== audience) return `aud ${claims.aud}`;
  if (!/^(mailto:|https:)/.test(claims.sub)) return "sub";
  if (claims.exp * 1000 < Date.now()) return "expired";
  const raw = Buffer.from(k, "base64url");
  const key = createPublicKey({
    key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33, 65).toString("base64url") },
    format: "jwk",
  });
  const ok = verifySig("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
  return ok ? null : "bad signature";
}

const pushServer = https.createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const id = req.url.split("/").pop();
    const dev = devices.get(id);
    if (!dev) return res.writeHead(410).end("unknown subscription");
    const next = dev.behaviour.shift() ?? 201;
    const entry = {
      at: Date.now(),
      status: next,
      headers: req.headers,
      vapidError: verifyVapid(req.headers.authorization, `https://127.0.0.1:${pushPort}`),
      payload: null,
      decryptError: null,
    };
    try {
      entry.payload = decryptAes128gcm(Buffer.concat(chunks), dev);
    } catch (e) {
      entry.decryptError = e.message;
    }
    dev.received.push(entry);
    if (next === 410) devices.delete(id);
    res.writeHead(next, next === 503 ? { "Retry-After": "1" } : {}).end();
  });
});
await new Promise((r) => pushServer.listen(0, "127.0.0.1", r));
const pushPort = pushServer.address().port;

function newDevice(label) {
  const id = randomBytes(8).toString("hex");
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const dev = { id, label, ecdh, auth: randomBytes(16), behaviour: [], received: [] };
  devices.set(id, dev);
  dev.subscription = {
    endpoint: `https://127.0.0.1:${pushPort}/push/${id}`,
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: dev.auth.toString("base64url") },
    deviceLabel: label,
  };
  return dev;
}

// ---------- 3. Isolated app + worker ----------
// PUSH_E2E_DATABASE_URL may point at a FRESH disposable PostgreSQL database (rehearsal stack).
const DB_URL = process.env.PUSH_E2E_DATABASE_URL ?? "file:./e2e-push.db";
if (!DB_URL.startsWith("file:") && !/\/[^/?]*e2e[^/?]*(\?|$)/.test(DB_URL)) throw new Error("PUSH_E2E_DATABASE_URL must name a disposable *e2e* database");
const vapid = webpush.generateVAPIDKeys();
vapidPublicKey = vapid.publicKey;
const env = {
  ...process.env,
  DATABASE_URL: DB_URL,
  NODE_ENV: "production",
  ALLOW_DEV_SEED: "true",
  COOKIE_SECURE: "false",
  APP_URL: BASE,
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: "mailto:push-e2e@example.invalid",
  PUSH_WORKER_INLINE: "false",
  PUSH_ENDPOINT_ALLOWLIST: `127.0.0.1:${pushPort}`,
  PUSH_TEST_CA_FILE: certFile,
  PUSH_WORKER_POLL_MS: "500",
};
if (DB_URL.startsWith("file:")) for (const f of ["e2e-push.db", "e2e-push.db-journal"]) rmSync(path.join(root, "prisma", f), { force: true });
for (const [args, label] of [
  [[path.join(root, "node_modules", "prisma", "build", "index.js"), "migrate", "deploy"], "migrate"],
  [[path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), "prisma/seed.ts"], "seed"],
]) {
  const r = spawnSync(node, args, { cwd: root, env, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${label} failed`);
}

const children = [];
function start(args, tag) {
  const p = spawn(node, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  const log = [];
  const sink = (d) => log.push(...d.toString().split(/\r?\n/).filter(Boolean).map((l) => `[${tag}] ${l}`));
  p.stdout.on("data", sink);
  p.stderr.on("data", sink);
  p.log = log;
  children.push(p);
  return p;
}
const stopAll = () => children.forEach((c) => c.exitCode === null && c.kill());
process.on("exit", () => {
  stopAll();
  rmSync(tmp, { recursive: true, force: true });
});
process.on("SIGINT", () => process.exit(130));

const server = start([path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "-p", PORT], "web");
const startWorker = () => start([path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), "scripts/push-worker.ts"], "worker");
let worker = startWorker();
const up = await waitFor(() => fetch(`${BASE}/login`).then((r) => r.ok, () => false), 30000, 500);
if (!up) {
  console.error(server.log.join("\n"));
  throw new Error("isolated server did not start");
}

// ---------- helpers ----------
async function login(email, next) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD, ...(next !== undefined ? { next } : {}) }),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, cookie: res.headers.get("set-cookie")?.split(";")[0], json };
}
function client(cookie) {
  return async (p, { method = "GET", body, headers = {} } = {}) => {
    const res = await fetch(`${BASE}${p}`, {
      method,
      redirect: "manual",
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text, headers: res.headers };
  };
}
const sessions = {};
for (const [k, email] of Object.entries({
  admin: "admin@scms.local",
  admin2: "admin@scms.local",
  gm: "gm@scms.local",
  sm: "senior.manager@scms.local",
  hr: "hr@scms.local",
  supZ: "sup.zahoor@scms.local",
  supF: "sup.fortress@scms.local",
})) {
  sessions[k] = client((await login(email)).cookie);
}
const anon = client(null);
const status = async () => (await sessions.admin2("/api/admin/push")).json;
const submit = async (title) =>
  (await sessions.supZ("/api/complaints", { method: "POST", body: { title, category: "PRINTER_TONER", description: "Secret detail: cabinet 4" } }))
    .json?.complaint;

try {
  console.log(`\nPush E2E against ${BASE} (mock push service https://127.0.0.1:${pushPort})\n`);

  console.log("1. Access control");
  check("unauthenticated device registration -> 401", (await anon("/api/push/subscriptions", { method: "POST", body: {} })).status === 401);
  const supDev = newDevice("supervisor phone");
  check("supervisor registers a phone too (201)", (await sessions.supZ("/api/push/subscriptions", { method: "POST", body: supDev.subscription })).status === 201);
  check("supervisor can send a test push to it (202)", (await sessions.supZ("/api/push/test", { method: "POST", body: { endpoint: supDev.subscription.endpoint } })).status === 202);
  check("GM cannot open the Admin push status API (403)", (await sessions.gm("/api/admin/push")).status === 403);
  check("cross-origin device registration rejected (403)",
    (await sessions.gm("/api/push/subscriptions", { method: "POST", body: {}, headers: { Origin: "https://evil.example" } })).status === 403);
  const cfg = (await sessions.gm("/api/push/config")).json;
  check("config exposes only the public VAPID key", cfg.enabled && cfg.publicKey === vapid.publicKey && !JSON.stringify(cfg).includes(vapid.privateKey));
  check("supervisor config says push is available", (await sessions.supZ("/api/push/config")).json.enabled === true);
  const ssrf = await sessions.gm("/api/push/subscriptions", { method: "POST", body: { ...newDevice("x").subscription, endpoint: `https://127.0.0.1:${PORT}/api/me` } });
  check("device endpoint outside the push-service allowlist rejected (400)", ssrf.status === 400);

  console.log("\n2. Opt-in for Admin (2 devices), Senior Manager and HR");
  const adminPhone = newDevice("Admin Android");
  const adminLaptop = newDevice("Admin laptop");
  const smPhone = newDevice("SM iPhone");
  const hrPhone = newDevice("HR Android");
  for (const [who, dev] of [["admin", adminPhone], ["admin2", adminLaptop], ["sm", smPhone], ["hr", hrPhone]]) {
    const r = await sessions[who]("/api/push/subscriptions", { method: "POST", body: dev.subscription });
    check(`${who}: device "${dev.label}" registered (201)`, r.status === 201, r.text);
  }
  const listed = (await sessions.admin("/api/push/subscriptions")).json.devices;
  check("Admin sees own 2 devices only", listed.length === 2 && listed.every((d) => d.deviceLabel.startsWith("Admin")));

  console.log("\n3. Printer and Toner -> push to the Senior Manager's and Admin's devices only");
  const t0 = Date.now();
  const c1 = await submit("[Push E2E] Printer ink has run out");
  check("supervisor submits complaint (201)", Boolean(c1?.id));
  const all3 = await waitFor(() => [adminPhone, adminLaptop, smPhone].every((d) => d.received.length >= 1));
  check("all 3 devices of the people it is routed to received a push", all3, JSON.stringify([adminPhone, adminLaptop, smPhone].map((d) => d.received.length)));
  console.log(`        (delivered in ${((Math.max(...[adminPhone, adminLaptop, smPhone].map((d) => d.received[0]?.at ?? 0)) - t0) / 1000).toFixed(1)} s)`);
  await sleep(1500);
  check("HR's device received nothing (not routed to HR)", hrPhone.received.length === 0);
  check("submitting supervisor's device received no complaint push", !supDev.received.some((m) => m.payload?.url === `/complaints/${c1.id}`));
  for (const dev of [adminPhone, smPhone]) {
    const m = dev.received[0];
    check(`${dev.label}: payload decrypts with the device keys (aes128gcm)`, m && !m.decryptError && m.payload, m?.decryptError);
    check(`${dev.label}: VAPID JWT signature valid`, m && m.vapidError === null, m?.vapidError);
    check(`${dev.label}: generic lock-screen text only`,
      m?.payload?.title === "New complaint" && !JSON.stringify(m.payload).match(/Printer|Zahoor|cabinet/));
    check(`${dev.label}: tap opens the complaint`, m?.payload?.url === `/complaints/${c1.id}`);
    check(`${dev.label}: stable tag + Topic + urgency + TTL headers`,
      m?.payload?.tag === `complaint-${c1.id}` && /^[A-Za-z0-9_-]{1,32}$/.test(m.headers.topic ?? "") && m.headers.urgency === "high" && Number(m.headers.ttl) > 0);
  }
  const inbox = (await sessions.sm("/api/notifications")).json.notifications[0];
  check("in-app notification still created", inbox?.link === `/complaints/${c1.id}`);

  console.log("\n4. Device receipt and tap (service worker callbacks)");
  const p = smPhone.received[0].payload;
  check("receipt with wrong token ignored", (await anon("/api/push/receipt", { method: "POST", body: { jobId: p.jobId, token: "x", event: "received" } })).status === 200);
  await anon("/api/push/receipt", { method: "POST", body: { jobId: p.jobId, token: p.receiptToken, event: "received" } });
  await anon("/api/push/receipt", { method: "POST", body: { jobId: p.jobId, token: p.receiptToken, event: "clicked" } });
  const j = (await status()).jobs.find((x) => x.id === p.jobId);
  check("Admin status shows accepted + device received + opened", j?.status === "ACCEPTED" && j.deviceReceivedAt && j.clickedAt, JSON.stringify(j));

  console.log("\n5. Tap-through when signed out returns to the complaint after sign-in");
  const page = await anon(`/complaints/${c1.id}`);
  const loc = page.headers.get("location") ?? "";
  check("signed-out tap redirects to sign-in with the complaint as next", page.status === 307 && loc.includes(`/login?next=%2Fcomplaints%2F${c1.id}`), `${page.status} ${loc}`);
  const back = await login("senior.manager@scms.local", `/complaints/${c1.id}`);
  check("after sign-in the Senior Manager is sent to the complaint", back.json?.redirectTo === `/complaints/${c1.id}`, JSON.stringify(back.json));
  const gmPage = await client(back.cookie)(`/complaints/${c1.id}`);
  check("Senior Manager sees the complaint page", gmPage.status === 200 && gmPage.text.includes("[Push E2E] Printer ink has run out"));
  const otherSite = await login("sup.fortress@scms.local", `/complaints/${c1.id}`);
  const denied = await client(otherSite.cookie)(`/complaints/${c1.id}`);
  check("other-site supervisor following the link still gets 404", denied.status === 404 && !denied.text.includes("Printer ink"));

  console.log("\n5b. Only the supervisor resolves; management's phones are told");
  check("Admin responds", (await sessions.admin(`/api/complaints/${c1.id}/respond`, { method: "POST", body: { remark: "on it" } })).status === 200);
  check("Admin cannot resolve (403)", (await sessions.admin(`/api/complaints/${c1.id}/resolve`, { method: "POST", body: {} })).status === 403);
  const smBefore = smPhone.received.length;
  check("the submitting supervisor resolves", (await sessions.supZ(`/api/complaints/${c1.id}/resolve`, { method: "POST", body: {} })).status === 200);
  const smGot = await waitFor(() => smPhone.received.length > smBefore);
  const smMsg = smPhone.received.at(-1);
  check("Senior Manager's phone receives a generic 'resolved' push", smGot && smMsg.payload.title === "Complaint resolved" && smMsg.payload.url === `/complaints/${c1.id}` && !JSON.stringify(smMsg.payload).match(/Printer|Zahoor|cabinet/));
  await sleep(1000);
  check("the supervisor's own phone gets no resolved push", !supDev.received.some((m) => m.payload?.title === "Complaint resolved"));
  for (const bad of ["//evil.example/x", "https://evil.example", "/\\evil.example", "/api/auth/logout"]) {
    const r = await login("hr@scms.local", bad);
    check(`unsafe next "${bad}" ignored`, r.json?.redirectTo === "/dashboard", r.json?.redirectTo);
  }

  console.log("\n6. Test notification goes only to the chosen device");
  const before = { phone: adminPhone.received.length, laptop: adminLaptop.received.length };
  const tst = await sessions.admin("/api/push/test", { method: "POST", body: { endpoint: adminPhone.subscription.endpoint } });
  check("test push queued (202)", tst.status === 202 && tst.json.jobId);
  await waitFor(async () => (await sessions.admin(`/api/push/jobs/${tst.json.jobId}`)).json.job.status === "ACCEPTED");
  check("test reached this device only", adminPhone.received.length === before.phone + 1 && adminLaptop.received.length === before.laptop);
  check("test text is a test message", adminPhone.received.at(-1).payload.title === "Test notification");
  check("GM cannot read Admin's test job", (await sessions.gm(`/api/push/jobs/${tst.json.jobId}`)).status === 404);
  check("HR cannot test-send to GM's device", (await sessions.hr("/api/push/test", { method: "POST", body: { endpoint: smPhone.subscription.endpoint } })).status === 404);

  console.log("\n7. Temporary failure is retried; expired subscription is cleaned up");
  adminPhone.behaviour.push(503); // first attempt fails with Retry-After: 1
  smPhone.behaviour.push(410); // the Senior Manager's phone subscription has expired
  const c2 = await submit("[Push E2E] No drinking water available");
  const retrying = await waitFor(async () => (await status()).jobs.find((x) => x.reference === c2.reference && x.device === "Admin Android" && x.status === "RETRYING"), 15000);
  check("Admin phone job shows RETRYING after a 503", Boolean(retrying), JSON.stringify((await status()).jobs.filter((x) => x.reference === c2.reference)));
  const expired = await waitFor(async () => (await status()).jobs.find((x) => x.reference === c2.reference && x.status === "EXPIRED"), 15000);
  check("Senior Manager job marked EXPIRED after 410", Boolean(expired));
  check("Senior Manager's expired device removed", (await sessions.sm("/api/push/subscriptions")).json.devices.length === 0);
  console.log("        waiting for retry backoff (30 s)…");
  const retried = await waitFor(() => adminPhone.received.filter((m) => m.payload?.url === `/complaints/${c2.id}`).length === 2, 45000, 1000);
  check("Admin phone receives the complaint on retry", retried);
  const hrJob = (await status()).jobs.find((x) => x.reference === c2.reference && x.device === "Admin Android");
  check("Admin phone job ACCEPTED after 2 attempts", hrJob?.status === "ACCEPTED" && hrJob.attempts === 2, JSON.stringify(hrJob));

  console.log("\n8. Submission does not depend on the worker or push service; restart delivers queued jobs");
  worker.kill();
  await waitFor(() => worker.exitCode !== null, 5000);
  const tStop = Date.now();
  const c3 = await submit("[Push E2E] Submitted while worker is down");
  check("complaint saved while the worker is stopped", Boolean(c3?.id) && Date.now() - tStop < 5000);
  await sleep(1500);
  const queued = (await status()).jobs.filter((x) => x.reference === c3.reference);
  check("its push jobs wait as QUEUED", queued.length === 2 && queued.every((x) => x.status === "QUEUED"), JSON.stringify(queued.map((x) => x.status)));
  worker = startWorker();
  const delivered = await waitFor(async () => (await status()).jobs.filter((x) => x.reference === c3.reference).every((x) => x.status === "ACCEPTED"), 30000, 500);
  check("restarted worker delivers the queued jobs", delivered);
  const dupes = adminLaptop.received.filter((m) => m.payload?.url === `/complaints/${c3.id}`).length;
  check("each device got it exactly once", dupes === 1, `got ${dupes}`);
  const st = await status();
  check("Admin status shows a healthy worker", st.worker.healthy === true);

  console.log("\n9. Explicit sign-out detaches only that device; a closed tab does not");
  const lo = await sessions.admin("/api/auth/logout", { method: "POST", body: { endpoint: adminPhone.subscription.endpoint }, headers: { Accept: "application/json" } });
  check("Admin signs out on the phone", lo.status === 200);
  const devs = (await sessions.admin2("/api/push/subscriptions")).json.devices;
  check("phone detached, laptop (other session) kept", devs.length === 1 && devs[0].deviceLabel === "Admin laptop");
  const nPhone = adminPhone.received.length;
  const c4 = await submit("[Push E2E] After sign-out");
  await waitFor(() => adminLaptop.received.some((m) => m.payload?.url === `/complaints/${c4.id}`));
  check("signed-out phone gets no further pushes", adminPhone.received.length === nPhone);
  check("laptop still receives (tab closed is not sign-out)", adminLaptop.received.some((m) => m.payload?.url === `/complaints/${c4.id}`));

  console.log("\n10. Shared device: another user signing in on the same browser takes it over");
  const rec = await sessions.hr("/api/push/reconcile", { method: "POST", body: { endpoint: adminLaptop.subscription.endpoint } });
  check("reconcile tells the browser to unsubscribe", rec.json?.unsubscribeBrowser === true);
  check("Admin no longer has the shared device", (await sessions.admin2("/api/push/subscriptions")).json.devices.length === 0);

  console.log("\n11. Pages stay private; headers");
  for (const pth of ["/dashboard", `/complaints/${c1.id}`, "/notifications", "/admin/push", "/account/notifications"]) {
    const r = await anon(pth);
    check(`${pth} signed out -> redirect to sign-in, no content`, r.status === 307 && !r.text.includes("Push E2E"));
  }
  const lanLoc = await new Promise((resolve) => {
    import("node:http").then(({ request }) =>
      request({ host: "127.0.0.1", port: PORT, path: "/dashboard", headers: { Host: `192.168.50.7:${PORT}` } }, (r) => {
        r.resume();
        resolve(r.headers.location ?? "");
      }).end(),
    );
  });
  check("sign-in redirect stays on the host the phone used (LAN address)", lanLoc.startsWith("/login?next=%2Fdashboard") || lanLoc.startsWith(`http://192.168.50.7:${PORT}/login`), lanLoc);
  const gmAdmin = await sessions.gm("/admin/push");
  check("Push status page is Admin-only", gmAdmin.status !== 200 && !gmAdmin.text.includes("Push delivery status"), String(gmAdmin.status));
  const cp = await sessions.admin2(`/complaints/${c1.id}`);
  check("complaint page not cacheable", /no-store/.test(cp.headers.get("cache-control") ?? ""), cp.headers.get("cache-control"));
  check("security headers present", cp.headers.get("x-frame-options") === "DENY" && cp.headers.get("x-content-type-options") === "nosniff" && /noindex/.test(cp.headers.get("x-robots-tag") ?? ""));
  const sw = await anon("/sw.js");
  check("service worker served with no-cache", sw.status === 200 && /no-cache/.test(sw.headers.get("cache-control") ?? ""));
  check("service worker stores nothing it fetches (no cache.put)", !sw.text.includes("cache.put(") && !sw.text.includes(".put("));
  const mf = await anon("/manifest.webmanifest");
  check("manifest served (standalone, icons)", mf.status === 200 && mf.json?.display === "standalone" && mf.json.icons?.length >= 3);
  check("phone alerts page renders for GM", (await sessions.gm("/account/notifications")).text.includes("Phone notifications"));

  console.log("\n12. Deactivated user's devices stop receiving");
  const gmDev2 = newDevice("SM new phone");
  await sessions.sm("/api/push/subscriptions", { method: "POST", body: gmDev2.subscription });
  const users = (await sessions.admin2("/api/admin/users")).json.users;
  const gmUser = users.find((u) => u.email === "senior.manager@scms.local");
  await sessions.admin2(`/api/admin/users/${gmUser.id}`, { method: "PATCH", body: { isActive: false } });
  const c5 = await submit("[Push E2E] After deactivation");
  await sleep(2500);
  check("deactivated Senior Manager's device gets nothing", !gmDev2.received.some((m) => m.payload?.url === `/complaints/${c5.id}`));
  await sessions.admin2(`/api/admin/users/${gmUser.id}`, { method: "PATCH", body: { isActive: true } });

  const allMsgs = [...devices.values(), adminPhone, adminLaptop, smPhone, hrPhone].flatMap((d) => d.received);
  check("no push anywhere ever contained complaint details", allMsgs.every((m) => !JSON.stringify(m.payload ?? {}).match(/Printer|drinking|Zahoor|cabinet/)));
} catch (e) {
  failures.push(`crashed: ${e.stack}`);
  console.error(e);
} finally {
  writeFileSync(path.join(tmp, "logs.txt"), [...server.log, ...worker.log].join("\n"));
  if (failures.length) {
    console.log("\n--- server/worker log tail ---");
    console.log([...server.log, ...children.flatMap((c) => (c === server ? [] : c.log))].slice(-40).join("\n"));
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  pushServer.close();
  stopAll();
  process.exit(failures.length ? 1 : 0);
}
