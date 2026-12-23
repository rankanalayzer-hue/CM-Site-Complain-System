// End-to-end HTTP verification. Normally run via `npm run verify:e2e`, which starts an
// ISOLATED server on http://127.0.0.1:3200 backed by a throwaway prisma/e2e.db.
// Refuses to target the dev server on port 3100 so local records are never touched.
import { existsSync, readFileSync } from "node:fs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3200";
if (new URL(BASE).port === "3100" && process.env.E2E_ALLOW_DEV_DB !== "true") {
  console.error("Refusing to run E2E checks against the dev server (port 3100). Use `npm run verify:e2e`.");
  process.exit(2);
}
const env = Object.fromEntries(
  (existsSync(new URL("../.env", import.meta.url)) ? readFileSync(new URL("../.env", import.meta.url), "utf8") : "")
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"]*)"?\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);
const PASSWORD = process.env.SEED_DEV_PASSWORD ?? env.SEED_DEV_PASSWORD;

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

async function login(email, password = PASSWORD) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  return { status: res.status, cookie, email };
}

function client(cookie) {
  const go = async (path, { method = "GET", body, headers = {} } = {}) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      redirect: "manual",
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text, location: res.headers.get("location") };
  };
  return { get: (p, o) => go(p, o), post: (p, body, o = {}) => go(p, { ...o, method: "POST", body }), patch: (p, body) => go(p, { method: "PATCH", body }), delete: (p) => go(p, { method: "DELETE" }) };
}

/** Parses "1 day, 3 hours, 20 minutes" / "45 seconds" back to seconds. */
function parseDuration(s) {
  let total = 0;
  for (const m of s.matchAll(/(\d+) (day|hour|minute|second)s?/g)) {
    total += Number(m[1]) * { day: 86400, hour: 3600, minute: 60, second: 1 }[m[2]];
  }
  return total;
}
const expectedDisplaySeconds = (sec) => (sec < 60 ? sec : Math.floor(sec / 60) * 60);

async function main() {
  console.log(`Verifying ${BASE}\n`);
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);

  console.log("1. Login and roles");
  const sessions = {};
  const cookies = {};
  for (const [key, email] of Object.entries({
    admin: "admin@scms.local", gm: "gm@scms.local", hr: "hr@scms.local",
    sm: "senior.manager@scms.local", director: "sir.sharjeel@scms.local", qa: "qa@scms.local",
    supZ: "sup.zahoor@scms.local", supF: "sup.fortress@scms.local",
  })) {
    const r = await login(email);
    check(`${email} can sign in`, r.status === 200 && r.cookie, `status=${r.status}`);
    sessions[key] = client(r.cookie);
    cookies[key] = r.cookie;
  }
  const bad = await login("admin@scms.local", "wrong-password");
  check("wrong password is rejected (401)", bad.status === 401);
  const anon = client(null);
  check("unauthenticated API call -> 401", (await anon.get("/api/complaints")).status === 401);
  const anonPage = await anon.get("/dashboard");
  check("unauthenticated page -> redirect to /login", [302, 307].includes(anonPage.status) && anonPage.location?.includes("/login"));
  const sites = (await sessions.admin.get("/api/sites")).json.sites;
  check("management sees every site that has a supervisor account", sites.length === 3);
  const fortressSite = sites.find((s) => s.name === "Fortress Stadium");
  const people = (await sessions.admin.get("/api/admin/users")).json.users;
  const idOf = (email) => people.find((p) => p.email === email)?.id;
  const ids = { hr: idOf("hr@scms.local"), gm: idOf("gm@scms.local"), admin: idOf("admin@scms.local") };
  check("Senior Manager and Director accounts exist", people.some((p) => p.role === "SENIOR_MANAGER") && people.some((p) => p.role === "DIRECTOR"));

  const unread = async (k) => (await sessions[k].get("/api/notifications/unread-count")).json.unread;
  const unreadAll = async () => Object.fromEntries(await Promise.all(["admin", "gm", "hr", "sm", "director"].map(async (k) => [k, await unread(k)])));

  console.log("\n2. Printer and Toner reaches the Senior Manager and Admin only");
  const before = await unreadAll();
  const title = `[E2E ${stamp}] Printer ink has run out`;
  const created = await sessions.supZ.post("/api/complaints", {
    title, category: "PRINTER_TONER", description: "E2E test complaint", siteId: fortressSite.id, // must be ignored
  });
  check("supervisor submits complaint (201)", created.status === 201, created.text);
  const c = created.json.complaint;
  check("site comes from supervisor assignment, not request body", c.site.name === "Zahoor Elahi Road");
  check("status Open + reference number generated", c.status === "OPEN" && /^CMP-\d{4}-\d{5}$/.test(c.reference), c.reference);
  check("severity Major, with a 60-minute response deadline", c.severity === "MAJOR" && Math.abs(Date.parse(c.deadlineAt) - Date.parse(c.submittedAt) - 60 * 60000) < 2000);
  check("submitted-by and server timestamp saved", c.submittedBy.name === "Supervisor Zahoor Elahi" && Math.abs(Date.parse(c.submittedAt) - Date.now()) < 60000);
  for (const k of ["admin", "sm"]) {
    const after = await unread(k);
    const top = (await sessions[k].get("/api/notifications")).json.notifications[0];
    check(`${k}: unread badge +1 (${before[k]} -> ${after})`, after === before[k] + 1);
    check(`${k}: notification shows site + title and opens the complaint`, top.title === title && top.siteName === "Zahoor Elahi Road" && top.link === `/complaints/${c.id}`);
  }
  for (const k of ["gm", "hr", "director"]) {
    check(`${k}: not notified and cannot open it`, (await unread(k)) === before[k] && (await sessions[k].get(`/api/complaints/${c.id}`)).status === 404);
  }
  check("supervisor's own notifications page opens (200)", (await sessions.supZ.get("/notifications")).status === 200);
  check("supervisors cannot open management-only pages", [302, 307].includes((await sessions.supZ.get("/history")).status) && [302, 307].includes((await sessions.supZ.get("/dashboard")).status) && [302, 307].includes((await sessions.supZ.get("/reports")).status));
  const supNotif = (await sessions.supZ.get("/api/notifications")).json;
  check("supervisor receives no new-complaint notification", !supNotif.notifications.some((n) => n.type === "COMPLAINT_SUBMITTED"));

  console.log("\n3. Site access enforcement");
  check("own-site supervisor: API detail 200", (await sessions.supZ.get(`/api/complaints/${c.id}`)).status === 200);
  const ownPage = await sessions.supZ.get(`/complaints/${c.id}`);
  check("own-site supervisor: detail page 200 with title", ownPage.status === 200 && ownPage.text.includes("[E2E"));
  const otherApi = await sessions.supF.get(`/api/complaints/${c.id}`);
  check("other-site supervisor: API detail denied (404)", otherApi.status === 404);
  const otherPage = await sessions.supF.get(`/complaints/${c.id}`);
  check("other-site supervisor: direct URL denied (404, no data leaked)", otherPage.status === 404 && !otherPage.text.includes(title) && !otherPage.text.includes(c.reference));
  const otherList = (await sessions.supF.get(`/api/complaints?status=all`)).json.complaints;
  check("other-site supervisor: list excludes it", !otherList.some((x) => x.id === c.id) && otherList.every((x) => x.site.name === "Fortress Stadium"));
  const otherSearch = (await sessions.supF.get(`/api/complaints?q=${encodeURIComponent(stamp)}`)).json.complaints;
  check("other-site supervisor: search excludes it", otherSearch.length === 0);
  const forced = (await sessions.supF.get(`/api/complaints?site=${c.site.id}`)).json.complaints;
  check("other-site supervisor: ?site= override ignored", forced.every((x) => x.site.name === "Fortress Stadium"));
  check("supervisor cannot respond (403)", (await sessions.supZ.post(`/api/complaints/${c.id}/respond`)).status === 403);
  check("other-site supervisor cannot resolve it (404)", (await sessions.supF.post(`/api/complaints/${c.id}/resolve`)).status === 404);
  const lo = await fetch(`${BASE}/api/auth/logout`, { method: "POST", redirect: "manual", headers: { Host: "192.168.1.50:3200" } });
  check("sign-out redirect stays on the host the user is on (relative /login)", lo.status === 303 && lo.headers.get("location") === "/login");
  check("cross-origin POST rejected (403)", (await sessions.admin.post(`/api/complaints/${c.id}/respond`, undefined, { headers: { Origin: "https://evil.example" } })).status === 403);

  console.log("\n4. Respond, assign, action and resolve");
  const resolvedRecords = [];
  for (const k of ["admin", "sm", "gm", "hr", "director"])
    check(`${k} (management) cannot resolve (403)`, (await sessions[k].post(`/api/complaints/${c.id}/resolve`)).status === 403);
  const resp = await sessions.admin.post(`/api/complaints/${c.id}/respond`, { remark: "Sending toner" });
  check("Admin responds -> response time recorded", resp.status === 200 && resp.json.complaint.respondedBy.name === "Dev Admin" && resp.json.complaint.responseSeconds >= 0);
  check("Senior Manager can no longer respond (409)", (await sessions.sm.post(`/api/complaints/${c.id}/respond`)).status === 409);
  const detailMgmt = await sessions.admin.get(`/complaints/${c.id}`);
  check("detail page shows severity, responder and remark history", detailMgmt.status === 200 && detailMgmt.text.includes("Major") && detailMgmt.text.includes("Sending toner") && detailMgmt.text.includes("History and remarks"));
  const supPage = await sessions.supZ.get(`/complaints/${c.id}`);
  check("submitting supervisor sees the Mark as Resolved button", supPage.text.includes("resolve-btn"));
  check("management does not see a Resolve button", !detailMgmt.text.includes("resolve-btn"));
  const adminBefore = await unread("admin");
  const res1 = await sessions.supZ.post(`/api/complaints/${c.id}/resolve`, { remark: "Toner replaced" });
  check("submitting supervisor resolves", res1.status === 200 && res1.json.complaint.status === "RESOLVED" && res1.json.complaint.resolvedBy.name === "Supervisor Zahoor Elahi" && res1.json.complaint.resolveSeconds !== null);
  check("Admin (who handled it) is told it was resolved", (await unread("admin")) === adminBefore + 1 && (await sessions.admin.get("/api/notifications")).json.notifications[0].type === "COMPLAINT_RESOLVED");
  resolvedRecords.push(res1.json.complaint);

  const b0 = await unreadAll();
  const site = (await sessions.supF.post("/api/complaints", { title: `[E2E ${stamp}] Canopy light broken`, category: "SITE_SAFETY", description: "E2E" })).json.complaint;
  const b1 = await unreadAll();
  check("Site Safety is Major", site.severity === "MAJOR");
  check("Site Safety notifies only the Senior Manager", b1.sm === b0.sm + 1 && b1.admin === b0.admin && b1.gm === b0.gm && b1.hr === b0.hr);
  check("Admin cannot assign (403)", (await sessions.admin.post(`/api/complaints/${site.id}/assign`, { assigneeId: ids.hr })).status === 403);
  const asg = await sessions.sm.post(`/api/complaints/${site.id}/assign`, { assigneeId: ids.hr, remark: "Please arrange an electrician" });
  check("Senior Manager assigns to HR; HR is notified only now", asg.status === 200 && asg.json.complaint.assignedTo?.name === "Dev HR" && (await unread("hr")) === b1.hr + 1);
  check("HR responds; the supervisor resolves", (await sessions.hr.post(`/api/complaints/${site.id}/respond`)).status === 200 && (await sessions.supF.post(`/api/complaints/${site.id}/resolve`)).json?.complaint?.resolvedBy?.name === "Supervisor Fortress");
  resolvedRecords.push((await sessions.hr.get(`/api/complaints/${site.id}`)).json.complaint);
  const infra = (await sessions.supF.post("/api/complaints", { title: `[E2E ${stamp}] Boundary wall crack`, category: "SITE_INFRASTRUCTURE", description: "E2E" })).json.complaint;
  check("Site Infrastructure is Minor with a 90-minute response", infra.severity === "MINOR" && Math.abs(Date.parse(infra.deadlineAt) - Date.parse(infra.submittedAt) - 90 * 60000) < 2000);
  const stk = (await sessions.supF.post("/api/complaints", { title: `[E2E ${stamp}] Price stickers missing`, category: "STICKERS", description: "E2E" })).json.complaint;
  check("Stickers is Critical with a 20-minute response and goes to the Senior Manager", stk.severity === "CRITICAL" && Math.abs(Date.parse(stk.deadlineAt) - Date.parse(stk.submittedAt) - 20 * 60000) < 2000 && (await sessions.sm.get(`/api/complaints/${stk.id}`)).status === 200 && (await sessions.gm.get(`/api/complaints/${stk.id}`)).status === 404);

  const other = (await sessions.supF.post("/api/complaints", { title: `[E2E ${stamp}] Something else`, category: "OTHER", description: "E2E" })).json.complaint;
  check("Other: no severity until the Senior Manager chooses", other.severity === null);
  check("Other: assigning without a severity is refused (400)", (await sessions.sm.post(`/api/complaints/${other.id}/assign`, { assigneeId: ids.gm })).status === 400);
  const og = await sessions.sm.post(`/api/complaints/${other.id}/assign`, { assigneeId: ids.gm, severity: "MAJOR" });
  check("Other: assigned to the GM as Major (GM step)", og.status === 200 && og.json.complaint.severity === "MAJOR" && og.json.complaint.stage === "GM");
  check("GM responds", (await sessions.gm.post(`/api/complaints/${other.id}/respond`)).status === 200);
  check("Admin starts an action (201)", (await sessions.admin.post(`/api/complaints/${other.id}/action`, { op: "start", remark: "Checking stock" })).status === 201);
  check("someone else cannot stop it (403)", (await sessions.sm.post(`/api/complaints/${other.id}/action`, { op: "stop" })).status === 403);
  check("supervisor cannot start actions (403)", (await sessions.supF.post(`/api/complaints/${other.id}/action`, { op: "start" })).status === 403);
  check("Admin stops it", (await sessions.admin.post(`/api/complaints/${other.id}/action`, { op: "stop" })).status === 200);
  check("GM cannot resolve (403)", (await sessions.gm.post(`/api/complaints/${other.id}/resolve`)).status === 403);
  const og2 = await sessions.supF.post(`/api/complaints/${other.id}/resolve`);
  check("the supervisor resolves", og2.status === 200 && og2.json.complaint.resolvedBy.name === "Supervisor Fortress");
  resolvedRecords.push(og2.json.complaint);
  const rep = await sessions.admin.get(`/reports?user=${ids.hr}`);
  check("Reports page shows the per-person table and HR's complaints", rep.status === 200 && rep.text.includes("By person") && rep.text.includes(site.reference));

  console.log("\n5. Concurrent and repeated resolution");
  const cc = (await sessions.supZ.post("/api/complaints", { title: `[E2E ${stamp}] Concurrency test`, category: "POWER_OUTAGE", description: "E2E" })).json.complaint;
  const responses = await Promise.all(["admin", "sm", "admin", "sm"].map((k) => sessions[k].post(`/api/complaints/${cc.id}/respond`)));
  const responders = responses.filter((r) => r.status === 200 && !r.json.alreadyResponded);
  check("concurrent Respond from Admin and Senior Manager: one wins", responders.length === 1, `winners=${responders.length}`);
  const attempts = await Promise.all(Array.from({ length: 9 }, () => sessions.supZ.post(`/api/complaints/${cc.id}/resolve`)));
  check("all 9 concurrent requests succeed (200)", attempts.every((a) => a.status === 200));
  const winners = attempts.filter((a) => !a.json.alreadyResolved);
  check("exactly one request wins", winners.length === 1, `winners=${winners.length}`);
  const w = winners[0]?.json.complaint;
  check("every response reports the same resolver/timestamp/duration", attempts.every((a) => a.json.complaint.resolvedBy.id === w.resolvedBy.id && a.json.complaint.resolvedAt === w.resolvedAt && a.json.complaint.resolutionSeconds === w.resolutionSeconds));
  await new Promise((r) => setTimeout(r, 1200));
  const retry = await sessions.supZ.post(`/api/complaints/${cc.id}/resolve`);
  check("later retry preserves original record", retry.json.alreadyResolved && retry.json.complaint.resolvedAt === w.resolvedAt && retry.json.complaint.resolvedBy.id === w.resolvedBy.id && retry.json.complaint.resolutionSeconds === w.resolutionSeconds);
  resolvedRecords.push(w);

  console.log("\n6. Duration matches saved timestamps");
  for (const r of resolvedRecords) {
    const diff = Math.floor((Date.parse(r.resolvedAt) - Date.parse(r.submittedAt)) / 1000);
    check(`${r.reference}: seconds (${r.resolutionSeconds}) = resolvedAt - submittedAt, shown "${r.resolutionDisplay}"`, r.resolutionSeconds === diff && parseDuration(r.resolutionDisplay) === expectedDisplaySeconds(diff));
  }
  const all = (await sessions.admin.get("/api/complaints?status=resolved")).json.complaints;
  const seeded = all.find((x) => x.title === "Power out after generator failed");
  if (seeded) {
    check(`seeded example shows "30 minutes" (${seeded.resolutionDisplay})`, seeded.resolutionDisplay === "30 minutes" && seeded.responseSeconds === 600);
  }
  const detail = await sessions.supZ.get(`/complaints/${cc.id}`);
  check("supervisor sees Resolved status + time taken on own-site detail page", detail.text.includes(w.resolutionDisplay) && detail.text.includes("Resolved"));
  check("supervisor does not see the internal remark history", !detail.text.includes("History and remarks"));
  const smNotes = (await sessions.sm.get("/api/notifications")).json.notifications.filter((n) => n.type === "COMPLAINT_RESOLVED");
  check("Senior Manager is told once that the complaint was resolved", smNotes.filter((n) => n.link === `/complaints/${cc.id}`).length === 1);
  const fortNotes = (await sessions.supF.get("/api/notifications")).json.notifications;
  check("other-site supervisor gets no resolved notice", !fortNotes.some((n) => n.link === `/complaints/${cc.id}`));
  const mineHtml = await sessions.supZ.get("/supervisor/complaints?status=resolved");
  check("supervisor My complaints shows the resolved complaint", mineHtml.status === 200 && mineHtml.text.includes(cc.reference));
  const hist = await sessions.admin.get("/history");
  check("management Previous complaints page lists it with time taken", hist.status === 200 && hist.text.includes(cc.reference) && hist.text.includes("Time taken"));
  const supResolved = (await sessions.supZ.get("/api/complaints?status=resolved")).json.complaints;
  check("supervisor's Resolved list shows duration", supResolved.some((x) => x.id === cc.id && x.resolutionDisplay));
  const dash = await sessions.admin.get(`/dashboard?status=resolved&site=${c.site.id}`);
  check("management Resolved view renders with PKT times", dash.status === 200 && dash.text.includes(c.reference) && dash.text.includes("PKT"));

  console.log("\n7. Supervisor accounts by management + forced password change");
  const email = `e2e-${stamp}@scms.local`;
  const zahoorSite = sites.find((s) => s.name === "Zahoor Elahi Road");
  const acct = { email, password: "initial-pass-123", designation: "Site Supervisor", siteId: zahoorSite.id };
  check("there is no sign-up page", [404, 307, 302].includes((await fetch(`${BASE}/signup`, { redirect: "manual" })).status) && [404, 405].includes((await fetch(`${BASE}/api/auth/register`, { method: "POST" })).status));
  check("supervisors cannot create accounts (403)", (await sessions.supZ.post("/api/admin/users", { ...acct, email: `self-${stamp}@scms.local` })).status === 403);
  check("management accounts cannot be created in the app (400)", (await sessions.admin.post("/api/admin/users", { ...acct, role: "HR" })).status === 400);
  check("password shorter than 10 chars rejected", (await sessions.gm.post("/api/admin/users", { ...acct, password: "short-1" })).status === 400);
  check("designation is required", (await sessions.gm.post("/api/admin/users", { ...acct, designation: "" })).status === 400);
  check("site is required", (await sessions.gm.post("/api/admin/users", { ...acct, siteId: undefined, siteName: " " })).status === 400);
  check("a typed new site name creates the account", (await sessions.hr.post("/api/admin/users", { ...acct, siteId: undefined, siteName: "E2E Model Town", email: `site-${email}` })).status === 201);
  for (const who of ["admin", "sm", "gm", "hr", "director", "qa"])
    check(`${who} sees the new site`, (await sessions[who].get("/api/sites")).json.sites.some((s) => s.name === "E2E Model Town"));
  check("GM, HR, Senior Manager and Sir Sharjeel open the Supervisor accounts page", (await Promise.all(["gm", "hr", "sm", "director"].map((k) => sessions[k].get("/admin/users")))).every((r) => r.status === 200 && r.text.includes("Create supervisor account")));
  check("supervisor is kept out of the accounts page", [302, 307].includes((await sessions.supZ.get("/admin/users")).status));
  check("GM's account list shows supervisors only", (await sessions.gm.get("/api/admin/users")).json.users.every((u) => u.role === "SITE_SUPERVISOR"));
  const nu = await sessions.hr.post("/api/admin/users", acct);
  check("HR creates a supervisor with e-mail, site, password and designation", nu.status === 201 && nu.json.user.site.name === "Zahoor Elahi Road" && nu.json.user.designation === "Site Supervisor");
  let tmp = await login(email, "initial-pass-123");
  const tmpLoginBody = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "initial-pass-123" }) }).then((r) => r.json());
  check("new user signs in and is sent to Change Password", tmp.status === 200 && tmpLoginBody.redirectTo === "/account/password" && tmpLoginBody.mustChangePassword === true);
  let tc = client(tmp.cookie);
  const blockedApi = await tc.get("/api/complaints");
  check("pending change: complaint API blocked (403 PASSWORD_CHANGE_REQUIRED)", blockedApi.status === 403 && blockedApi.json.code === "PASSWORD_CHANGE_REQUIRED");
  const blockedPage = await tc.get("/supervisor");
  check("pending change: app pages redirect to /account/password", [302, 303, 307].includes(blockedPage.status) && blockedPage.location?.includes("/account/password"));
  check("pending change: Change Password page loads", (await tc.get("/account/password")).status === 200);
  const mism = await tc.post("/api/account/password", { currentPassword: "initial-pass-123", newPassword: "my-own-pass-123", confirmPassword: "my-own-pass-124" });
  check("confirmation mismatch rejected", mism.status === 400);
  const wrongCur = await tc.post("/api/account/password", { currentPassword: "nope-nope-nope", newPassword: "my-own-pass-123", confirmPassword: "my-own-pass-123" });
  check("wrong current password rejected", wrongCur.status === 400);
  const changed = await tc.post("/api/account/password", { currentPassword: "initial-pass-123", newPassword: "my-own-pass-123", confirmPassword: "my-own-pass-123" });
  check("password changed; same session now has access", changed.status === 200 && (await tc.get("/api/complaints")).status === 200);
  check("old password no longer works", (await login(email, "initial-pass-123")).status === 401);

  console.log("\n8. Admin Reset Password (one-time temporary password)");
  const second = await login(email, "my-own-pass-123");
  check("user signs in with own password", second.status === 200);
  check("GM cannot reset a management password (404)", (await sessions.gm.post(`/api/admin/users/${ids.hr}/reset-password`)).status === 404);
  const rs = await sessions.gm.post(`/api/admin/users/${nu.json.user.id}/reset-password`);
  const temp = rs.json?.tempPassword;
  check("GM reset returns a temporary password once", rs.status === 200 && /^[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$/.test(temp ?? ""));
  check("reset invalidates all existing sessions", (await tc.get("/api/me")).status === 401 && (await client(second.cookie).get("/api/me")).status === 401);
  check("previous password no longer works", (await login(email, "my-own-pass-123")).status === 401);
  const users = (await sessions.admin.get("/api/admin/users")).json.users;
  check("user list does not expose password data", !JSON.stringify(users).includes(temp) && !JSON.stringify(users).includes("passwordHash"));
  tmp = await login(email, temp);
  tc = client(tmp.cookie);
  check("temp password signs in but only to Change Password", tmp.status === 200 && (await tc.get("/api/complaints")).status === 403);
  check("user sets a new password with the temp password", (await tc.post("/api/account/password", { currentPassword: temp, newPassword: "after-reset-pass-1", confirmPassword: "after-reset-pass-1" })).status === 200);
  check("temp password is one-time (no longer valid)", (await login(email, temp)).status === 401);
  check("GM reaches Change Password API (reusing the same password is rejected)", (await sessions.gm.post("/api/account/password", { currentPassword: PASSWORD, newPassword: PASSWORD, confirmPassword: PASSWORD })).status === 400);

  console.log("\n9. Edit, deactivate and delete a supervisor account");
  const newEmail = `e2e-moved-${stamp}@scms.local`;
  let fresh = await login(email, "after-reset-pass-1");
  const ed = await sessions.sm.patch(`/api/admin/users/${nu.json.user.id}`, { email: newEmail, designation: "Senior Supervisor" });
  check("Senior Manager changes the e-mail and designation", ed.status === 200 && ed.json.user.email === newEmail && ed.json.user.designation === "Senior Supervisor");
  check("old session ends; sign-in works with the new e-mail only", (await client(fresh.cookie).get("/api/me")).status === 401 && (await login(email, "after-reset-pass-1")).status === 401 && (await login(newEmail, "after-reset-pass-1")).status === 200);
  check("Sir Sharjeel sets a new password", (await sessions.director.patch(`/api/admin/users/${nu.json.user.id}`, { password: "director-set-pass-1" })).status === 200 && (await login(newEmail, "director-set-pass-1")).status === 200);
  fresh = await login(newEmail, "director-set-pass-1");
  check("Admin deactivates user", (await sessions.admin.patch(`/api/admin/users/${nu.json.user.id}`, { isActive: false })).status === 200);
  check("deactivated user's existing session is revoked", (await client(fresh.cookie).get("/api/me")).status === 401);
  check("deactivated user cannot sign in", (await login(newEmail, "director-set-pass-1")).status === 401);
  check("supervisors cannot delete accounts (403)", (await sessions.supZ.delete(`/api/admin/users/${nu.json.user.id}`)).status === 403);
  check("management accounts cannot be deleted", (await sessions.admin.delete(`/api/admin/users/${ids.hr}`)).status === 400);
  check("GM deletes the supervisor account", (await sessions.gm.delete(`/api/admin/users/${nu.json.user.id}`)).status === 200);
  check("deleted account is gone from the list", !(await sessions.gm.get("/api/admin/users")).json.users.some((u) => u.id === nu.json.user.id));
  const re = await sessions.gm.post("/api/admin/users", { ...acct, email: newEmail });
  check("a new account can be created with the same e-mail", re.status === 201 && re.json.user.id !== nu.json.user.id && (await login(newEmail, "initial-pass-123")).status === 200);
  check("supervisors cannot edit their own profile (403)", (await sessions.supZ.patch("/api/account/profile", { name: "Someone Else" })).status === 403);
  check("management edits own designation", (await sessions.hr.patch("/api/account/profile", { designation: "HR Manager" })).json?.designation === "HR Manager");

  console.log("\n9b. QA: sees everything, changes nothing, chats with everyone");
  const qaList = (await sessions.qa.get("/api/complaints?status=all&pageSize=100")).json;
  const adminList = (await sessions.admin.get("/api/complaints?status=all&pageSize=100")).json;
  check("QA sees every complaint (same total as Admin)", qaList.pagination.total === adminList.pagination.total && qaList.pagination.total > 0, `${qaList.pagination.total} vs ${adminList.pagination.total}`);
  check("QA sees every site with an account", (await sessions.qa.get("/api/sites")).json.sites.length === 4);
  for (const p of ["/dashboard", "/history", "/reports", `/complaints/${stk.id}`, "/chat?group=MANAGEMENT"])
    check(`QA opens ${p}`, (await sessions.qa.get(p)).status === 200);
  const qaDetail = await sessions.qa.get(`/complaints/${stk.id}`);
  check("QA sees no Respond / Assign / Action / Resolve buttons", !/resolve-btn|>Respond<|Start action|>Assign</.test(qaDetail.text));
  check("QA's menu has no Supervisor accounts", !(await sessions.qa.get("/dashboard")).text.includes("Supervisor accounts"));
  check("QA cannot open the accounts page", [302, 307].includes((await sessions.qa.get("/admin/users")).status));
  check("QA cannot create a complaint (403)", (await sessions.qa.post("/api/complaints", { title: "QA test", category: "OTHER", description: "Should fail" })).status === 403);
  check("QA cannot create an account (403)", (await sessions.qa.post("/api/admin/users", { ...acct, email: `qa-made-${stamp}@scms.local` })).status === 403);
  check("QA cannot respond (403)", (await sessions.qa.post(`/api/complaints/${stk.id}/respond`)).status === 403);
  check("QA cannot assign (403)", (await sessions.qa.post(`/api/complaints/${stk.id}/assign`, { assigneeId: ids.hr })).status === 403);
  check("QA cannot start an action (403)", (await sessions.qa.post(`/api/complaints/${stk.id}/action`, { op: "start" })).status === 403);
  check("QA cannot resolve (403)", (await sessions.qa.post(`/api/complaints/${stk.id}/resolve`)).status === 403);
  check("QA writes in the Management Team group", (await sessions.qa.post("/api/chat/group/MANAGEMENT", { body: `QA check ${stamp}` })).status === 201);
  check("QA is not in the Sites & Management group (403)", (await sessions.qa.post("/api/chat/group/ALL_STAFF", { body: "x" })).status === 403);
  const qaId = (await sessions.qa.get("/api/me")).json.user.id;
  check("QA messages a supervisor personally", [200, 201].includes((await sessions.qa.post(`/api/chat/direct/${ids.supZ ?? (await sessions.supZ.get("/api/me")).json.user.id}`, { body: "Hello from QA" })).status));
  check("Sir Sharjeel messages QA personally", [200, 201].includes((await sessions.director.post(`/api/chat/direct/${qaId}`, { body: "Hello QA" })).status));

  console.log("\n10. Login rate limiting (5 failures / 15 min -> 15 min lockout)");
  const victim = `ratelimit-${stamp}@scms.local`;
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await login(victim, "wrong-password")).status);
  check(`5 x 401 then 429 (${statuses.join(",")})`, statuses.slice(0, 5).every((s) => s === 401) && statuses[5] === 429);
  const lockedRes = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: victim, password: "x" }) });
  check("lockout response is generic and carries Retry-After", lockedRes.status === 429 && Number(lockedRes.headers.get("retry-after")) > 0 && !(await lockedRes.text()).includes(victim));
  check("other accounts unaffected by the lockout", (await login("gm@scms.local")).status === 200);

  console.log("\n11. Pagination beyond 200 records");
  const N = 205;
  const tag = `PG${stamp}`;
  for (let i = 0; i < N; i += 15) {
    await Promise.all(
      Array.from({ length: Math.min(15, N - i) }, (_, j) =>
        sessions.supZ.post("/api/complaints", { title: `[E2E] ${tag} bulk ${i + j}`, category: "OTHER", description: `bulk ${i + j}` }),
      ),
    );
  }
  async function walk(c, qs) {
    const first = (await c.get(`/api/complaints?${qs}&page=1`)).json;
    const ids = first.complaints.map((x) => x.id);
    for (let p = 2; p <= first.pagination.totalPages; p++) ids.push(...(await c.get(`/api/complaints?${qs}&page=${p}`)).json.complaints.map((x) => x.id));
    return { ids, ...first.pagination };
  }
  const g = await walk(sessions.sm, `status=all&q=${tag}&pageSize=25`);
  check(`management search+paging reaches all ${N} (total=${g.total}, pages=${g.totalPages})`, g.total === N && g.ids.length === N && new Set(g.ids).size === N && g.totalPages === 9);
  const z = await walk(sessions.supZ, `status=all&q=${tag}&pageSize=50`);
  check("own-site supervisor sees all of them across pages", z.total === N && new Set(z.ids).size === N);
  const fz = await walk(sessions.supF, `status=all&q=${tag}`);
  check("other-site supervisor: total 0 for the same search", fz.total === 0 && fz.ids.length === 0);
  const allMine = await walk(sessions.supF, "status=all&pageSize=100");
  check("other-site supervisor totals cover only own site", allMine.ids.length === allMine.total && !allMine.ids.some((id) => g.ids.includes(id)));
  const pageHtml = await sessions.sm.get(`/dashboard?status=open&q=${tag}&page=9`);
  check("dashboard page 9 renders with filters kept in pager links", pageHtml.status === 200 && pageHtml.text.includes(`Showing 201–205 of 205`) && pageHtml.text.includes(`q=${tag}`) && pageHtml.text.includes("page=8"));
  const oldestOfBatch = g.ids[g.ids.length - 1];
  check("oldest record (#205) still opens directly", (await sessions.sm.get(`/api/complaints/${oldestOfBatch}`)).status === 200);

  console.log("\nChat");
  const supZId = (await sessions.supZ.get("/api/me")).json.user.id;
  const supFId = (await sessions.supF.get("/api/me")).json.user.id;
  const del = (c, p) => c.get(p, { method: "DELETE" });
  const sent = await sessions.supZ.post(`/api/chat/${supZId}`, { body: `[E2E ${stamp}] chat from supervisor` });
  check("supervisor sends a chat message (201)", sent.status === 201, sent.text);
  const msgId = sent.json?.message?.id;
  const gmReply = await sessions.gm.post(`/api/chat/${supZId}`, { body: `[E2E ${stamp}] reply from GM` });
  check("GM replies in that supervisor's chat (201)", gmReply.status === 201, gmReply.text);
  const hrView = (await sessions.hr.get(`/api/chat/${supZId}`)).json;
  check("HR sees both messages with designations", hrView.messages.some((m) => m.senderRole === "Site Supervisor" && m.body?.includes(stamp)) && hrView.messages.some((m) => m.senderRole === "GM" && m.body?.includes(stamp)));
  check("other supervisor cannot open that chat (403)", (await sessions.supF.get(`/api/chat/${supZId}`)).status === 403);
  check("other supervisor cannot post into it (403)", (await sessions.supF.post(`/api/chat/${supZId}`, { body: "x" })).status === 403);
  const fView = (await sessions.supF.get(`/api/chat/${supFId}`)).json;
  check("other supervisor's own chat does not contain it", !fView.messages.some((m) => (m.body ?? "").includes(stamp)));
  check("other supervisor cannot pin or delete it (404)", (await sessions.supF.patch(`/api/chat/messages/${msgId}`, { action: "pin", duration: "7d" })).status === 404 && (await del(sessions.supF, `/api/chat/messages/${msgId}?for=me`)).status === 404);
  check("supervisor cannot list all chats", (await sessions.supZ.get("/api/chat")).json.chats.length === 0);
  check("GM cannot edit the supervisor's message (403)", (await sessions.gm.patch(`/api/chat/messages/${msgId}`, { action: "edit", body: "x" })).status === 403);
  check("supervisor edits own message within a minute", (await sessions.supZ.patch(`/api/chat/messages/${msgId}`, { action: "edit", body: `[E2E ${stamp}] chat from supervisor (edited)` })).json?.message?.edited === true);
  check("GM pins the message", (await sessions.gm.patch(`/api/chat/messages/${msgId}`, { action: "pin", duration: "24h" })).status === 200 && (await sessions.supZ.get(`/api/chat/${supZId}`)).json.pinned.some((p) => p.id === msgId));
  check("GM cannot delete the supervisor's message for everyone (403)", (await del(sessions.gm, `/api/chat/messages/${msgId}?for=everyone`)).status === 403);
  check("GM deletes own reply for everyone", (await del(sessions.gm, `/api/chat/messages/${gmReply.json?.message?.id}?for=everyone`)).status === 200 && (await sessions.supZ.get(`/api/chat/${supZId}`)).json.messages.some((m) => m.id === gmReply.json.message.id && m.deleted));
  const chatPage = await sessions.supZ.get("/chat");
  check("supervisor chat page opens (200)", chatPage.status === 200 && chatPage.text.includes("Management group"));
  const mgmtChatPage = await sessions.gm.get(`/chat?with=${supZId}`);
  check("management chat page lists supervisors and opens one (200)", mgmtChatPage.status === 200 && mgmtChatPage.text.includes("Supervisor Zahoor Elahi"));

  console.log("\nPersonal chats");
  const gmId = (await sessions.gm.get("/api/me")).json.user.id;
  const hrId = (await sessions.hr.get("/api/me")).json.user.id;
  const dm = await sessions.supZ.post(`/api/chat/direct/${gmId}`, { body: `[E2E ${stamp}] private to GM` });
  check("supervisor sends a personal message to GM (201)", dm.status === 201, dm.text);
  const gmDm = (await sessions.gm.get(`/api/chat/direct/${supZId}`)).json;
  check("GM sees it in the personal chat", gmDm.kind === "direct" && gmDm.messages.some((m) => m.body?.includes("private to GM")));
  const hrDm = (await sessions.hr.get(`/api/chat/direct/${supZId}`)).json;
  check("HR's personal chat with the same supervisor does not contain it", !hrDm.messages.some((m) => (m.body ?? "").includes("private to GM")));
  const grp = (await sessions.hr.get(`/api/chat/${supZId}`)).json;
  check("personal message is not in the group chat", !grp.messages.some((m) => (m.body ?? "").includes("private to GM")));
  check("HR cannot act on the GM's personal message (404)", (await sessions.hr.patch(`/api/chat/messages/${dm.json?.message?.id}`, { action: "pin", duration: "24h" })).status === 404);
  check("supervisor cannot message another supervisor personally (403)", (await sessions.supZ.post(`/api/chat/direct/${supFId}`, { body: "x" })).status === 403);
  check("HR and GM can chat personally (201)", (await sessions.hr.post(`/api/chat/direct/${gmId}`, { body: `[E2E ${stamp}] HR to GM` })).status === 201);
  const supList = (await sessions.supZ.get("/api/chat")).json.direct;
  check("supervisor's personal contacts are only management", supList.length > 0 && supList.every((c) => ["Admin", "GM", "HR", "QA", "Senior Manager"].includes(c.role)));
  check("GM's chat list shows the new personal message", (await sessions.gm.get("/api/chat")).json.direct.some((c) => c.userId === supZId && c.unread >= 0 && (c.lastMessage ?? "").includes("private to GM")));
  check("personal chat page opens (200)", (await sessions.supZ.get(`/chat?dm=${hrId}`)).status === 200);

  console.log("\nShared groups, Director rules, attachments, forwarding");
  const directorId = people.find((p) => p.role === "DIRECTOR").id;
  check("supervisor posts in Sites & Management (201)", (await sessions.supZ.post("/api/chat/group/ALL_STAFF", { body: `[E2E ${stamp}] all staff` })).status === 201);
  check("other supervisor and HR see it", (await sessions.supF.get("/api/chat/group/ALL_STAFF")).json.messages.some((m) => (m.body ?? "").includes(`[E2E ${stamp}] all staff`)) && (await sessions.hr.get("/api/chat/group/ALL_STAFF")).status === 200);
  check("Director is not in Sites & Management (403)", (await sessions.director.get("/api/chat/group/ALL_STAFF")).status === 403);
  check("Director posts in Management Team (201)", (await sessions.director.post("/api/chat/group/MANAGEMENT", { body: `[E2E ${stamp}] management` })).status === 201);
  check("supervisor cannot open Management Team (403)", (await sessions.supZ.get("/api/chat/group/MANAGEMENT")).status === 403);
  check("supervisor cannot message the Director (403)", (await sessions.supZ.post(`/api/chat/direct/${directorId}`, { body: "x" })).status === 403);
  check("Director cannot message a supervisor (403)", (await sessions.director.post(`/api/chat/direct/${supZId}`, { body: "x" })).status === 403);
  check("Director cannot open a supervisor's group chat (403)", (await sessions.director.get(`/api/chat/${supZId}`)).status === 403);
  check("Senior Manager can message the Director (201)", (await sessions.sm.post(`/api/chat/direct/${directorId}`, { body: `[E2E ${stamp}] to Sir` })).status === 201);
  const dirList = (await sessions.director.get("/api/chat")).json;
  check("Director's chat list: Management Team + management only", dirList.shared.map((g) => g.target).join() === "group:MANAGEMENT" && dirList.direct.every((c) => c.role !== "Site Supervisor"));

  const form = new FormData();
  form.append("file", new Blob([Buffer.from("89504e470d0a1a0a", "hex")], { type: "image/png" }), "e2e-photo.png");
  form.append("body", `[E2E ${stamp}] photo`);
  const up = await fetch(`${BASE}/api/chat/direct/${gmId}`, { method: "POST", headers: { Cookie: cookies.supZ }, body: form });
  const upJson = await up.json();
  check("supervisor sends a photo (201)", up.status === 201 && upJson.message?.kind === "IMAGE" && upJson.message.file?.inline === true, JSON.stringify(upJson));
  const dl = await fetch(`${BASE}${upJson.message?.file?.url}`, { headers: { Cookie: cookies.gm } });
  check("GM downloads the photo with the right type", dl.status === 200 && dl.headers.get("content-type") === "image/png" && (await dl.arrayBuffer()).byteLength === 8);
  check("HR cannot download it (404)", (await fetch(`${BASE}${upJson.message?.file?.url}`, { headers: { Cookie: cookies.hr } })).status === 404);
  const badForm = new FormData();
  badForm.append("file", new Blob(["x"], { type: "text/html" }), "x.html");
  check("HTML files are refused (400)", (await fetch(`${BASE}/api/chat/direct/${gmId}`, { method: "POST", headers: { Cookie: cookies.supZ }, body: badForm })).status === 400);
  const loc = await sessions.supZ.post("/api/chat/group/ALL_STAFF", { location: { lat: 31.5204, lng: 74.3587, accuracy: 15, liveMinutes: 15 } });
  check("supervisor shares live location (201)", loc.status === 201 && loc.json.message.location?.live === true);
  check("live location update accepted", (await sessions.supZ.patch(`/api/chat/messages/${loc.json.message.id}`, { action: "location", lat: 31.53, lng: 74.36 })).status === 200);
  check("sharing stops", (await sessions.supZ.patch(`/api/chat/messages/${loc.json.message.id}`, { action: "stopLive" })).status === 200);
  const fwd = await sessions.gm.post(`/api/chat/messages/${upJson.message?.id}/forward`, { targets: ["group:MANAGEMENT"] });
  check("GM forwards the photo to Management Team", fwd.status === 200 && fwd.json.forwarded === 1);
  const mt = (await sessions.director.get("/api/chat/group/MANAGEMENT")).json.messages;
  const fwdMsg = mt.find((m) => m.forwarded && m.kind === "IMAGE");
  check("Director sees the forwarded photo and can open it", !!fwdMsg && (await fetch(`${BASE}${fwdMsg.file.url}`, { headers: { Cookie: cookies.director } })).status === 200);
  check("supervisor cannot forward into Management Team (403)", (await sessions.supZ.post(`/api/chat/messages/${upJson.message?.id}/forward`, { targets: ["group:MANAGEMENT"] })).status === 403);
  const permissions = (await fetch(`${BASE}/login`)).headers.get("permissions-policy") ?? "";
  check("camera, microphone and location allowed for this site", permissions.includes("camera=(self)") && permissions.includes("microphone=(self)") && permissions.includes("geolocation=(self)"));

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log("Failures:\n - " + failures.join("\n - "));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
