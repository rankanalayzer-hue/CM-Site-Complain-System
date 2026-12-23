// Writes the settings for the live host to .secrets/ (git-ignored). Prints no secrets.
//
//   npm run hosting:env -- --url https://your-domain.com
//
// - .secrets/hostinger.env        import into Hostinger after adding the database address
// - .secrets/hostinger-cron.txt   the command for the Hostinger cron job
// Management accounts are copied (name, e-mail, role, designation; never passwords) from dev.db, read-only.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import webpush from "web-push";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = process.argv[process.argv.indexOf("--url") + 1];
if (!process.argv.includes("--url") || !/^https:\/\/[^/\s]+$/.test(url ?? "")) {
  console.error("Usage: npm run hosting:env -- --url https://your-domain.com");
  process.exit(1);
}
const dir = path.join(root, ".secrets");
const envFile = path.join(dir, "hostinger.env");
if (existsSync(envFile) && !process.argv.includes("--force")) {
  console.error(".secrets/hostinger.env already exists. New keys would disconnect every phone; use --force to replace it.");
  process.exit(1);
}
const rows = new DatabaseSync(path.join(root, "prisma", "dev.db"), { readOnly: true })
  .prepare(`SELECT role, name, email, designation FROM User WHERE role <> 'SITE_SUPERVISOR' AND isActive AND deletedAt IS NULL ORDER BY role`)
  .all();
const accounts = rows.map((r) => [r.role, r.name, r.email, r.designation ?? ""].map((s) => String(s).replace(/[|;\n]/g, " ")).join("|")).join(";");
const vapid = webpush.generateVAPIDKeys();
const cron = randomBytes(24).toString("hex");
const env = {
  DATABASE_URL: "PASTE-SUPABASE-SESSION-POOLER-ADDRESS-HERE",
  APP_ENV: "production",
  APP_URL: url,
  COOKIE_SECURE: "true",
  SESSION_TTL_HOURS: "168",
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: url,
  PUSH_WORKER_INLINE: "true",
  CRON_SECRET: cron,
  SETUP_ACCOUNTS: accounts,
  SETUP_ADMIN_PASSWORD: randomBytes(9).toString("hex"),
};
mkdirSync(dir, { recursive: true });
writeFileSync(envFile, Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
writeFileSync(path.join(dir, "hostinger-cron.txt"), `curl -fsS -m 100 -H "Authorization: Bearer ${cron}" ${url}/api/cron\n`);
console.log(`Wrote .secrets/hostinger.env and .secrets/hostinger-cron.txt (${rows.length} management accounts).`);
