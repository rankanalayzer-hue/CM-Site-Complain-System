/** The database the automated tests may wipe. Refuses anything that is not clearly disposable. */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL ?? "file:./test.db";
  if (url.startsWith("file:")) {
    if (!/^file:\.\/(test|e2e)[\w-]*\.db$/.test(url)) throw new Error(`Refusing to run tests against ${url}`);
    return url;
  }
  const u = new URL(url);
  const db = u.pathname.replace(/^\//, "");
  if (!/^postgres(ql)?:$/.test(u.protocol) || !/test/i.test(db) || process.env.SCMS_DISPOSABLE_TEST_DB !== "yes") {
    throw new Error("Refusing to run tests: PostgreSQL test DB name must contain 'test' and SCMS_DISPOSABLE_TEST_DB=yes must be set.");
  }
  return url;
}

export const isPostgresTest = () => !testDatabaseUrl().startsWith("file:");
