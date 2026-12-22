/**
 * First Admin for a fresh installation:
 *
 *   npx tsx scripts/create-admin.ts --name "Full Name" --email it.admin@company.com
 *
 * Prints a one-time temporary password ONCE to this terminal (it is not logged or stored in
 * plaintext). Sign in with it; the app then requires a new password. Refuses to run if an
 * active Admin already exists.
 */
import { createFirstAdmin } from "../src/lib/bootstrap";
import { prisma } from "../src/lib/db";

const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : undefined;
};

createFirstAdmin({ name: arg("--name") ?? "", email: arg("--email") ?? "" })
  .then(({ user, tempPassword }) => {
    process.stdout.write(
      `\nFirst Admin created: ${user.name} <${user.email}>\n` +
        `One-time temporary password (shown only now, valid ${process.env.TEMP_PASSWORD_TTL_HOURS ?? 72} h):\n\n    ${tempPassword}\n\n` +
        `Sign in with it, choose a new password, then create the other accounts under Users.\n`,
    );
  })
  .catch((e) => {
    console.error(`Not created: ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
