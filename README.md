# Site Complaint Management System

An internal web app for site complaints across all company sites (a site is added by typing its name when creating its supervisor's account). Site Supervisors submit complaints. Admin, GM and HR get an in-app notification and resolve them. Each resolution records who resolved it, when, and how long it took.

Admin, GM and HR can also get **phone notifications** (Web Push) on Android and iPhone.

**Stack:** Next.js 15 (App Router) + TypeScript + Prisma 6 + web-push.

- **Locally:** SQLite.
- **Hosting:** PostgreSQL. The setup is rehearsed in Docker; see [docs/HOSTING.md](docs/HOSTING.md) and [docs/POSTGRES.md](docs/POSTGRES.md).
- **Not deployed yet.** Going live needs your approval and the inputs listed in [docs/HOSTING.md](docs/HOSTING.md#what-you-need-before-going-live).

## Start it on Windows (PowerShell)

Open PowerShell in `C:\complain system`, then start the server:

```powershell
npm start
```

The app is then at **http://localhost:3100**. Leave the window open; press `Ctrl+C` to stop it. Other PCs on the office network can use `http://<this-PC's-IP>:3100`, if Windows Firewall allows port 3100.

If `npm start` says the port is in use, find the old process:

```powershell
netstat -ano | findstr :3100
```

Then stop it, putting its number in place of `<PID>`:

```powershell
Stop-Process -Id <PID>
```

After changing code, stop the server, then rebuild and start again:

```powershell
npm run build
npm start
```

Port **3100** is used because port 3000 is taken by Docker Desktop on this PC.

### First-time setup on a new machine

```powershell
npm install
copy .env.example .env        # then edit SEED_DEV_PASSWORD
npx prisma migrate deploy     # creates prisma/dev.db
npx prisma db seed            # 9 sites + development users + example complaints
npm run build
npm start
```

### Updating an existing installation (keeps all data)

```powershell
npx prisma migrate deploy
npm run build
npm start
```

`migrate deploy` only applies new migrations and never deletes data. Take a copy of `prisma\dev.db` first. A backup taken before the password-management migration is in `prisma\backups\`.

## Development logins

These accounts come from `prisma/seed.ts`. All of them use the password in `.env` → `SEED_DEV_PASSWORD`. They are for development only and are never created when `NODE_ENV=production`.

| E-mail | Role | Site |
|---|---|---|
| admin@scms.local | Admin | all |
| gm@scms.local | GM | all |
| hr@scms.local | HR | all |
| sup.zahoor@scms.local | Site Supervisor | Zahoor Elahi Road |
| sup.fortress@scms.local | Site Supervisor | Fortress Stadium |
| sup.qsg@scms.local | Site Supervisor | QS Galleria |

## Account management

| Action | Who | How |
|---|---|---|
| Create a user | Admin | **Users → Create user**. Enter name, e-mail, initial password (at least 10 characters) and role. A Site Supervisor must be given exactly one site. The user must replace the initial password at first sign-in. |
| Move a supervisor to another site | Admin | **Users →** change the site drop-down. Their access moves immediately. |
| Deactivate / reactivate | Admin | **Users → Deactivate**. Deactivated users are signed out at once and cannot sign in. Admin cannot deactivate their own account. |
| Reset a forgotten password | Admin | **Users → Reset password → confirm**. A one-time temporary password (e.g. `k7Hq-29Xm-pR4v`) is shown **once**; give it to the user privately. Resetting does all of the following: signs the user out everywhere, makes the old password stop working, clears any login lockout, and means the temporary password expires after 72 h if it isn't used. |
| First sign-in after create or reset | The user | They are sent straight to **Change password**. Every other page and API is blocked until they set their own password (`403 PASSWORD_CHANGE_REQUIRED` from the API). |
| Change own password | Every user | **Change password** link in the header. Requires the current password and the new password typed twice. The new password must be at least 10 characters and different from the old one. Other devices are signed out. |

Temporary and new passwords are never logged or stored in plaintext. Only bcrypt hashes are saved. Session tokens are stored as SHA-256 hashes.

### Login protection (rate limiting)

| Rule | Default | Setting in `.env` |
|---|---|---|
| Failed sign-ins per e-mail before lockout | **5 within 15 minutes** | `LOGIN_MAX_FAILURES`, `LOGIN_WINDOW_MINUTES` |
| Lockout (cooldown) | **15 minutes** | `LOGIN_LOCKOUT_MINUTES` |
| Failed sign-ins per client IP | 20 within 15 minutes, **only when `TRUST_PROXY=true`** behind a reverse proxy | `LOGIN_IP_MAX_FAILURES` |
| Wrong current password on Change Password | 5 → 15-minute lockout of that form | same as above |

- During a lockout, even the correct password is refused. The response is `429` with `Retry-After` and a generic "Too many failed sign-in attempts" message.
- Unknown e-mails are counted and locked exactly like real ones, so lockouts don't reveal which accounts exist.
- Wrong password, unknown e-mail and deactivated account all return the same `401` message.
- A successful sign-in clears that e-mail's counter.
- Counters are kept in the database (`AuthThrottle` table), so a restart doesn't reset them.
- To unlock someone early, Admin uses **Reset password**.

## Complaint lists

The management dashboard (`/dashboard`) and the supervisor dashboard (`/supervisor`) are paginated on the server: 25 per page by default, with 50 or 100 selectable.

- **Filtering before paging:** filters (site, Open/Resolved/All, search on reference, title or description) apply to every record the user may see before paging, so totals and page counts are always correct.
- **Filters are kept:** pager links keep the current filters.
- **Stable order:** newest first by submission time (Resolved view: by resolution time), with ties broken by id.
- **Site isolation:** supervisors only ever see their own site, in lists, search results, totals and direct complaint links. Another site's complaint returns "Complaint not available" (404).
- **Resolved records** show reference, site, title, submitted by, submitted at, resolved by, resolved at and time taken. Times are shown in Asia/Karachi (PKT). Time taken is real elapsed time, including nights, weekends and holidays.

Resolving asks for confirmation in an in-app dialog (**Cancel** / **Confirm – mark Resolved**). Simultaneous or repeated Resolve clicks keep the first resolver, timestamp and duration.

New notifications appear automatically. The unread badge and inbox check every 15 seconds and whenever the window regains focus, so a new complaint shows up within about 15 s (5.2 s was measured in acceptance testing). Dashboards refresh every 30 s.

## Phone notifications (Web Push)

When a supervisor submits a complaint, every active Admin, GM and HR user still gets the in-app notification. Each phone or computer they have opted in also gets a push.

- **Lock-screen text is always generic:** "New site complaint / Open the Site Complaints app to view it". Tapping opens the complaint. If the phone is signed out, sign-in returns straight to it, and the usual permissions apply.
- **Supervisors never receive pushes** and cannot register devices.
- **Durable delivery:** push jobs are saved in the **same transaction** as the complaint and notifications. A **worker** delivers them in the background, so a slow or failing push service never blocks a submission.
- **Retries:** after 30 s, 2 min, 10 min, 30 min, then 60 min, up to 6 attempts, honouring `Retry-After`.
- **Expired devices:** a device the push service reports as gone (404/410) is removed. A device that fails 3 jobs in a row is also removed.
- **Duplicates and restarts:** a restarted worker re-claims unfinished jobs after 60 s. A stable tag per complaint stops a repeat from showing twice.
- **Eligibility is re-checked just before sending.** Deactivated or demoted users and removed devices get nothing.
- **When devices are dropped:**
  - **Sign out** on a device stops its pushes. Simply closing the tab or app does not.
  - When a different person signs in on the same browser, the previous person's registration is removed.
  - Deactivating a user, or an Admin password reset, removes all of that user's devices.
- **Admin → Push status** shows:
  - whether the worker is running;
  - job counts by status: queued, sending, retrying, accepted, failed, expired, skipped;
  - recent jobs, with when the push service *accepted* each one and when the phone itself reported *receipt* and *opened*;
  - every registered device.
- **Locally**, the worker runs inside `npm start` (`PUSH_WORKER_INLINE=true`). In hosting it is a separate service (`npm run worker`).

### Enable notifications on a phone (Admin, GM, HR)

Push needs **HTTPS**, so phones can only enable it on the hosted address. On `http://<PC-IP>:3100` the page explains that a secure address is needed.

**Android** (Chrome, Edge or Samsung Internet):

1. Open the app and sign in. Optionally, use the browser menu → **Add to Home screen / Install app**.
2. Tap **Phone alerts → Enable phone notifications → Allow**.
3. Tap **Send test notification**. The page shows *queued → accepted → received by this device*.
4. If notifications are blocked: Android Settings → Apps → Chrome → Notifications. Also, in Chrome, tap the lock icon → Permissions → Notifications → Allow.

**iPhone / iPad** (iOS 16.4 or later; Apple allows web push only for Home Screen apps):

1. In **Safari**, open the app → **Share** → **Add to Home Screen** → **Add**.
2. Open **Complaints** from the Home Screen and sign in.
3. Tap **Phone alerts → Enable phone notifications → Allow**, then **Send test notification**.
4. If notifications are blocked: Settings → Notifications → Complaints → Allow Notifications.

The same steps are on the in-app **Phone alerts** page. Each person can register up to 10 devices, see them listed, and turn any of them off.

### Phone check (pending: needs real devices)

The browser pane used for testing cannot receive real pushes from Google or Apple, so these checks are **pending**. Run them after the app is on HTTPS:

1. **Android:** enable notifications as GM, then send a test. Record whether it arrived.
2. **Android, app closed:** close Chrome completely (swipe it away) and lock the phone. As a supervisor on another device, submit a complaint. Expected:
   - within about 10 s the lock screen shows "New site complaint" with no details;
   - Admin → Push status shows the job *accepted* and *device received*.
3. **Android, tap-through:** tap the notification. The complaint opens, after sign-in if needed. Push status shows *opened*.
4. **iPhone:** repeat steps 1–3 from the Home Screen app. Also check with the app removed from the app switcher.
5. **Sign-out:** sign out on the phone and submit another complaint. No push arrives on that phone.
6. **Permission denied:** block notifications in the phone settings, then open Phone alerts. The page explains how to allow them again.

## Tests (never touch `dev.db`)

```powershell
npm run typecheck
npm test              # Vitest: 83 unit/integration tests on a throwaway prisma\test.db
npm run build
npm run verify:e2e    # isolated server on http://127.0.0.1:3200 (prisma\e2e.db): 80 HTTP checks
npm run verify:push   # isolated server on 3201 (prisma\e2e-push.db) + separate worker + local mock push service: 73 push checks
npm run e2e:server    # isolated server left running for manual/browser testing (Ctrl+C to stop)
npm run rehearsal     # Docker: PostgreSQL + HTTPS stack, all suites on PostgreSQL, then removed (see docs/HOSTING.md)
```

`verify:push` checks the full push path:

- It runs a mock HTTPS push service that **decrypts** each push with the simulated phone's keys and verifies the VAPID signature.
- It covers delivery to all Admin/GM/HR devices and none to supervisors, the generic text, the tap-through link, return after sign-in, test-to-one-device, receipts, and a retry after a 503.
- It also covers expiry after a 410, submission while the worker is down followed by delivery after a restart with no duplicates, sign-out detach, a shared device, deactivation, private pages and security headers.

Pushes to real Google or Apple servers, and real phones, are the pending phone check above.

`npm run verify:e2e` refuses to target port 3100, so your real records are never touched. To reset the **dev** database to a clean seed, run this yourself. It deletes everything in `prisma\dev.db`:

```powershell
npx prisma migrate reset --force
```

## Manual acceptance checklist

Use `npm run e2e:server` for a throwaway copy (http://127.0.0.1:3200), or the real app on 3100. Use a different browser or private window per user. Different hosts (`127.0.0.1`, `localhost`) also keep sign-ins separate.

1. [ ] Sign in as **sup.zahoor** on a phone or narrow window. **New complaint** shows the site as read-only. Submit "Printer ink has run out" (Equipment). You should see a reference number (CMP-YYYY-NNNNN) and the status Open.
2. [ ] With **GM** already on the dashboard, the bell badge goes up within ~15 s without reloading.
3. [ ] **Admin**, **GM** and **HR** each see the notification (site + title) in their own **Inbox**.
4. [ ] Sign in as **sup.fortress**. Pasting the complaint's URL shows "Complaint not available", and searching "Printer" finds nothing.
5. [ ] As GM, open the complaint from the notification, press **Mark as Resolved**, then **Cancel**. Reload: it is still Open.
6. [ ] Press **Mark as Resolved → Confirm**. You should see the status Resolved, Resolved by GM, the resolved time in PKT, and the time taken.
7. [ ] As sup.zahoor, **Resolved** tab: the complaint shows the resolver, times and time taken.
8. [ ] Management **Resolved** view, filtered by site, shows the same record. Page links keep the filters.
9. [ ] Admin → **Users → Reset password** for a supervisor. A temporary password is shown once. Signing in with it opens **Change password**, and other pages redirect back there until a new password is set.
10. [ ] Enter a wrong password 5 times for one account. The 6th attempt (even with the right password) says "Too many failed sign-in attempts".
11. [ ] Admin deactivates a user. That user is signed out and cannot sign in.
12. [ ] **Change password** from the header works for any role, and the old password stops working.

## How it works

| Requirement | Where |
|---|---|
| Individual logins, DB-backed sessions (httpOnly cookie, token stored hashed) | `src/lib/auth.ts`, `src/lib/session.ts` |
| Password change, Admin reset, temporary passwords, forced change | `src/lib/passwords.ts`, `/account/password`, `api/account/password`, `api/admin/users/[id]/reset-password` |
| Login and password-change throttling | `src/lib/throttle.ts`, `api/auth/login` |
| Site scoping. The site comes from the user's DB record, never from the request | `src/lib/access.ts` (`complaintScope`), used by every list, search, count and detail query in `src/lib/complaints.ts` |
| Server-side pagination | `listComplaints` (`src/lib/complaints.ts`), `src/components/Pagination.tsx` |
| Complaint + reference number + one notification per active Admin/GM/HR in **one transaction** | `createComplaint` |
| Reusable notifications | `src/lib/notifications.ts` (`notifyRoles` / `notifyManagement`) |
| Race-safe, idempotent resolution: a single conditional `UPDATE … WHERE status='OPEN'`; the first writer wins | `resolveComplaint` |
| Duration = real elapsed seconds, saved as `resolutionSeconds`; display in Asia/Karachi | `src/lib/time.ts` |
| Cross-site POST protection: SameSite=Lax cookie + Origin check | `src/lib/http.ts` |
| SQLite: one DB connection, so concurrent submissions queue instead of timing out | `src/lib/db.ts` |

## Phase 2

Google Business Profile / Google Reviews are **not** part of Phase 1. For the design notes, see [docs/PHASE2-GOOGLE-REVIEWS.md](docs/PHASE2-GOOGLE-REVIEWS.md).

## Known limitations

- No e-mail, SMS or WhatsApp. Notifications are in-app (checked every 15 s) plus optional phone push.
- Phone push needs the HTTPS hosted address. It is not available on plain `http://` LAN addresses.
- No self-service "forgot password". Users ask an Admin to reset it.
- Per-IP login limits need a trusted reverse proxy (`TRUST_PROXY=true`). On plain localhost/LAN, limits apply per account.
- On phones, complaint and user tables are shown as cards. The Admin navigation row scrolls sideways.
- Complaints cannot be edited, reopened or commented on.
- No HTTPS on localhost. Production sets `COOKIE_SECURE=true` and `APP_ENV=production`, and the server refuses to start with an unsafe configuration.
- `npm audit` reports advisories in the Prisma 6 **CLI** dev tool (`effect`, `deepmerge-ts`). They are not in the running app.
