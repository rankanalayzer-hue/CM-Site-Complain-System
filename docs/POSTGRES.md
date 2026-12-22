# PostgreSQL (hosting) and SQLite (local)

Local development keeps **SQLite** (`prisma/dev.db`, `prisma/schema.prisma`). Hosting uses **PostgreSQL**.

- **One source of truth:** `prisma/schema.prisma`.
- **Generated schema:** `scripts/make-postgres-schema.mjs` writes `prisma/postgres/schema.prisma`. It sets the provider to `postgresql` and makes every `DateTime` a `timestamptz`.
- **Separate migrations:** PostgreSQL has its own history in `prisma/postgres/migrations`.
- **Image build:** the Docker image swaps both in at build time, so your local Prisma client and `dev.db` are never touched.

## Behaviour on PostgreSQL

All of the following was verified in the rehearsal (`npm run rehearsal`).

| Behaviour | How it is handled |
|---|---|
| Search ignores case | `listComplaints` adds `mode: "insensitive"` when `DATABASE_URL` is PostgreSQL. SQLite `LIKE` already ignores case. Tested on both. |
| Concurrent submissions | The yearly counter uses a single upsert (native `ON CONFLICT`). 30 simultaneous submissions get unique sequential references. |
| Concurrent resolution | A conditional `UPDATE … WHERE status='OPEN'` means exactly one of Admin, GM and HR wins. |
| Login throttling | Single-statement atomic counters. Concurrent failures are all counted. |
| Push jobs | They are leased with conditional updates, so several workers never send the same job. |
| Atomic submission | Complaint, notifications and push jobs share one transaction. This is tested with an insert-failure trigger on both databases. |
| Timezone | UTC is stored as `timestamptz`. Display is in Asia/Karachi. |

## Changing the schema later

1. Edit `prisma/schema.prisma` and create the SQLite migration as usual (`npx prisma migrate dev --name …` against `dev.db`, after a backup).
2. Run `npm run db:pg-schema` to regenerate `prisma/postgres/schema.prisma`. The Docker build runs `--check` and fails if you forget this step.
3. Create the matching PostgreSQL migration against a **disposable** database, for example the rehearsal Postgres on `127.0.0.1:55432`:

   ```
   npx prisma migrate diff --from-migrations prisma/postgres/migrations --to-schema-datamodel prisma/postgres/schema.prisma --shadow-database-url <disposable url> --script > prisma/postgres/migrations/<timestamp>_<name>/migration.sql
   ```

4. Run `npm run rehearsal`.
5. In production, run only `prisma migrate deploy` (the setup step). Never run `migrate dev` or `migrate reset` there.

## Running the tests on PostgreSQL

The rehearsal does this for you:

```
TEST_DATABASE_URL=postgresql://…/scms_test SCMS_DISPOSABLE_TEST_DB=yes npx vitest run
E2E_DATABASE_URL=postgresql://…/scms_e2e node scripts/e2e-server.mjs
PUSH_E2E_DATABASE_URL=postgresql://…/scms_push_e2e node scripts/verify-push-e2e.mjs
```

These commands wipe their database, so the test helpers check it first:

- `vitest` refuses any PostgreSQL database whose name lacks `test`, or when `SCMS_DISPOSABLE_TEST_DB=yes` is not set;
- the E2E scripts refuse any database whose name lacks `e2e`;
- each of these databases must start empty: the rehearsal creates them fresh on every run.
