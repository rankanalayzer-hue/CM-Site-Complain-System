# Hosting the Site Complaints app

> **Hostinger web hosting (Business plan) with Supabase:** follow [HOSTINGER.md](HOSTINGER.md). This page describes the Docker setup.

**Status:** prepared and rehearsed locally. Nothing has been deployed or purchased.

The production setup has four parts:

- one Docker image, run as two services (**web** and **worker**);
- a managed **PostgreSQL** database;
- **HTTPS** on a real domain;
- a one-time **setup** step.

## What you need before going live

These inputs must come from you:

| # | Input | Why |
|---|---|---|
| 1 | **Approval to buy and deploy** on a host (e.g. Railway, Render or Fly.io), and who pays | Nothing is deployed without your approval |
| 2 | **Domain / sub-domain** (e.g. `complaints.yourcompany.com`) and access to its DNS | Push notifications and iPhone Home Screen apps need HTTPS on a stable address |
| 3 | **Managed PostgreSQL** with daily backups and point-in-time restore (normally included with the host) | Production database |
| 4 | **Contact e-mail for push services** (`VAPID_SUBJECT`, e.g. `mailto:it@yourcompany.com`) | Google, Apple and Mozilla require a contact address |
| 5 | **First Admin's name and work e-mail** | For `create-admin` |
| 6 | Which local records, if any, to carry over (see "Importing records") | The local database has only example and test records today |
| 7 | One Android phone and one iPhone (iOS 16.4+) for the final device check | See README, "Phone check" |

## Services

All services use the image built from `Dockerfile`. Its build switches Prisma to `prisma/postgres/schema.prisma` and `prisma/postgres/migrations`.

| Service | Command | Restart | Health check |
|---|---|---|---|
| **setup** (pre-deploy / release step, runs on every deploy) | `npx prisma migrate deploy && node node_modules/tsx/dist/cli.mjs prisma/seed.ts` | none: a failure blocks the deploy | n/a |
| **web** | default `CMD` (`next start -p $PORT`) | on failure, always | `GET /login` returns 200 |
| **worker** (one instance is enough; more are safe) | `node node_modules/tsx/dist/cli.mjs scripts/push-worker.ts` | always | Admin, then **Push status**: worker "Running" |

How the setup and worker behave:

- **setup:** with `APP_ENV=production`, the seed creates or updates **only the nine sites**. It never creates development users or example complaints. Running it again is safe.
- **worker crash or restart:** a job in progress is leased for 60 s and then picked up again.
- **worker stop:** `SIGTERM` finishes the current batch first.

The rehearsal confirmed both: a killed worker was restarted by the restart policy, and a stop was clean.

> **On Railway:** make one project with three parts: a PostgreSQL database, a **web** service and a **worker** service, both from this repository using the Dockerfile builder.
> - **web:** set the pre-deploy command to the *setup* command above, the health-check path to `/login`, and the restart policy to *On failure*.
> - **worker:** set the start command above and the restart policy to *Always*.
>
> Railway is phasing out `railway.json` files in favour of `.railway/railway.ts`. Its documentation could not be fetched while this was prepared, so these settings are given for the dashboard rather than as a file.

## Environment variables (web and worker)

| Variable | Value |
|---|---|
| `APP_ENV` | `production` (the app refuses to start if the next five are wrong) |
| `DATABASE_URL` | the host's PostgreSQL URL (`postgresql://…`); add `?connection_limit=10` |
| `COOKIE_SECURE` | `true` |
| `APP_URL` | `https://complaints.yourcompany.com` |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | generate once: `npx web-push generate-vapid-keys`. Keep the private key **secret**. If it changes, every phone must enable notifications again |
| `VAPID_SUBJECT` | `mailto:it@yourcompany.com` |
| `PUSH_WORKER_INLINE` | `false` (the worker service delivers) |
| `TRUST_PROXY` | `true` (the host's proxy sets `X-Forwarded-For`, which enables per-IP login limits) |
| `SESSION_TTL_HOURS` | e.g. `12` |
| `ENABLE_HSTS` | `true` **at build time**, once the domain serves HTTPS |

Never set these in production (the start-up check refuses them):

- `ALLOW_DEV_SEED`
- `SEED_DEV_PASSWORD`
- `PUSH_ENDPOINT_ALLOWLIST`
- `PUSH_TEST_CA_FILE`

## First start

1. Deploy. The setup step migrates the empty database and seeds the 9 sites.
2. Create the first Admin from the host's shell for the web service:

   ```
   node node_modules/tsx/dist/cli.mjs scripts/create-admin.ts --name "Full Name" --email it.admin@yourcompany.com
   ```

   - It prints a **one-time temporary password once**. It is not logged.
   - The password must be changed at first sign-in and expires after 72 h.
   - The command refuses to run if an active Admin already exists.
3. Sign in at `https://…/login`, choose a new password, and create the GM, HR and supervisor accounts under **Users**. Each new user must change the initial password at first sign-in.
4. Each Admin, GM and HR user enables **Phone alerts** on their phone (README, "Enable notifications on a phone").

## Importing records (optional, repeatable)

```powershell
node scripts/export-sqlite.mjs --list
node scripts/export-sqlite.mjs --refs CMP-2026-00001,CMP-2026-00002 --out bundle.json
# or: --all-real   (everything not tagged [E2E] / [UI test] / [Push E2E])
```

Then, with `DATABASE_URL` pointing at the target:

```
npx tsx scripts/import-bundle.ts bundle.json --dry-run
npx tsx scripts/import-bundle.ts bundle.json
```

How the import treats your data:

- **Local database:** opened **read-only**. Nothing in it changes.
- **References and history:** complaints keep their reference, timestamps and resolution.
- **Existing records:** a reference that already exists is **never overwritten**, so the import can be repeated safely.
- **Reference counter:** raised so that new references do not collide.
- **People:** matched by e-mail. Anyone not found is created **inactive**, and an Admin activates them with Reset password.
- **Development accounts (`@scms.local`):** become inactive "(imported)" placeholders. They never carry a password.
- **Not included:** passwords, sessions, notifications and push devices are never exported.

## Backups

- Turn on the host's **daily automatic backups** and **point-in-time recovery**. Keep at least 7 days.
- Before each schema change, also take an on-demand backup, or a logical dump:

  ```
  pg_dump --format=custom --no-owner "$DATABASE_URL" > scms-YYYYMMDD.dump
  ```

- **Restore drill:** at least once, restore into a new database and point a temporary copy of the app at it.
- **Local data:** `prisma/dev.db` is not part of production. Backups of it are in `prisma/backups/`.

## Privacy checklist (verified in the rehearsal)

- Signed-out requests to any page redirect to `/login`. No complaint content is returned.
- Complaint pages and API responses carry `Cache-Control: no-store`. The service worker never stores pages or API data.
- The session cookie is `Secure; HttpOnly; SameSite=Lax` over HTTPS.
- Responses carry `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin` and `X-Robots-Tag: noindex`. `robots.txt` disallows everything.
- Lock-screen pushes say only "New site complaint". Details appear after the user signs in, with the usual site permissions.

## Local rehearsal

`npm run rehearsal` builds the image and starts an isolated stack:

- Docker project `scms-rehearsal`;
- PostgreSQL on `127.0.0.1:55432`, using throwaway in-memory storage;
- Caddy HTTPS on `https://localhost:8443`.

It then runs every check in `scripts/rehearsal.mjs`:

- the full automated test suite, the HTTP E2E checks and the push E2E checks, against disposable PostgreSQL databases;
- first-Admin creation;
- an import run twice;
- worker crash and restart;
- refusal to start with an unsafe configuration.

When it finishes it removes the stack. `--keep` leaves the stack running.
