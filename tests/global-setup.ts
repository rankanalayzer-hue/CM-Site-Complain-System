import { execSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { testDatabaseUrl } from "./db-url";

/**
 * Builds a fresh, isolated test database and applies the real migrations.
 * - SQLite (default): prisma/test.db, deleted and recreated every run (never dev.db).
 * - PostgreSQL (TEST_DATABASE_URL): only a disposable database whose name contains "test"
 *   and only when SCMS_DISPOSABLE_TEST_DB=yes; the rehearsal stack creates a fresh one.
 */
export default function setup() {
  const url = testDatabaseUrl();
  if (url.startsWith("file:")) {
    for (const f of ["test.db", "test.db-journal"]) rmSync(path.resolve(process.cwd(), "prisma", f), { force: true });
  }
  execSync("npx prisma migrate deploy", { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } });
}
