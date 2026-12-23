/**
 * Startup checks for a live deployment (APP_ENV=production). Returns a list of problems;
 * the server refuses to start while any remain, so a misconfigured host fails loudly
 * instead of running with insecure cookies, a local database or dev accounts.
 */
export function productionConfigProblems(env: Record<string, string | undefined> = process.env): string[] {
  const problems: string[] = [];
  const db = env.DATABASE_URL ?? "";
  if (!/^postgres(ql)?:\/\//.test(db)) problems.push("DATABASE_URL must be a PostgreSQL URL (postgresql://…).");
  if (env.COOKIE_SECURE !== "true") problems.push("COOKIE_SECURE must be \"true\" (HTTPS-only session cookie).");
  let appUrl: URL | null = null;
  try {
    appUrl = new URL(env.APP_URL ?? "");
  } catch {
    /* handled below */
  }
  if (!appUrl || appUrl.protocol !== "https:") problems.push("APP_URL must be the public https:// address of the app.");
  if (env.ALLOW_DEV_SEED === "true") problems.push("ALLOW_DEV_SEED must not be set in production.");
  if (env.SEED_DEV_PASSWORD) problems.push("SEED_DEV_PASSWORD must not be set in production.");
  if (env.PUSH_ENDPOINT_ALLOWLIST) problems.push("PUSH_ENDPOINT_ALLOWLIST is for isolated tests only; remove it.");
  if (env.PUSH_TEST_CA_FILE) problems.push("PUSH_TEST_CA_FILE is for isolated tests only; remove it.");
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) problems.push("VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set.");
  if (!/^(mailto:|https:\/\/)/.test(env.VAPID_SUBJECT ?? "")) {
    problems.push("VAPID_SUBJECT must be a contact address such as mailto:it@your-company.com.");
  } else if (/example\.(invalid|com)/.test(env.VAPID_SUBJECT ?? "")) {
    problems.push("VAPID_SUBJECT still uses a placeholder address.");
  }
  return problems;
}

/** Checks made during a hosted build, so a wrong setting stops the deploy with a clear message. */
export function hostingBuildProblems(env: Record<string, string | undefined> = process.env): string[] {
  const problems: string[] = [];
  if (env.APP_ENV !== "production") problems.push("APP_ENV must be \"production\".");
  problems.push(...productionConfigProblems(env));
  if (/\.pooler\.supabase\.com:6543\b/.test(env.DATABASE_URL ?? ""))
    problems.push("DATABASE_URL uses Supabase's Transaction pooler (port 6543). Use the Session pooler address (port 5432).");
  if (/\[YOUR-PASSWORD\]/i.test(env.DATABASE_URL ?? ""))
    problems.push("DATABASE_URL still contains [YOUR-PASSWORD]. Put the database password there.");
  return problems;
}
