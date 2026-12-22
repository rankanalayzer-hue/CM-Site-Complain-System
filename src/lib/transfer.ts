import { randomBytes } from "node:crypto";
import type { ComplaintCategory, ComplaintStatus, Role } from "@prisma/client";
import { prisma } from "./db";
import { hashPassword } from "./auth";

/**
 * Portable bundle of selected records (complaints + the people named on them), produced by
 * scripts/export-sqlite.mjs and loaded by scripts/import-bundle.ts. Passwords, sessions,
 * notifications and push devices are never part of a bundle.
 */
export type BundleUser = {
  key: string; // stable id from the source database
  name: string;
  email: string | null; // null = development/test account: imported as an inactive placeholder
  role: Role;
  siteCode: string | null;
};
export type BundleComplaint = {
  reference: string;
  siteCode: string;
  title: string;
  category: ComplaintCategory;
  description: string;
  status: ComplaintStatus;
  submittedAt: string;
  submittedByKey: string;
  resolvedAt: string | null;
  resolvedByKey: string | null;
  resolutionSeconds: number | null;
};
export type Bundle = {
  format: "scms-bundle";
  version: 1;
  exportedAt: string;
  users: BundleUser[];
  complaints: BundleComplaint[];
};

export type ImportReport = {
  complaintsCreated: string[];
  complaintsSkipped: string[]; // reference already present: never overwritten
  usersMatched: number;
  usersCreated: number;
  countersRaised: Record<string, number>;
};

const placeholderEmail = (key: string) => `imported-${key.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 24)}@import.invalid`;

function assertBundle(b: unknown): asserts b is Bundle {
  const x = b as Bundle;
  if (!x || x.format !== "scms-bundle" || x.version !== 1 || !Array.isArray(x.users) || !Array.isArray(x.complaints))
    throw new Error("Not an scms-bundle v1 file.");
  const keys = new Set(x.users.map((u) => u.key));
  for (const c of x.complaints) {
    if (!/^CMP-\d{4}-\d{5}$/.test(c.reference)) throw new Error(`Bad reference ${c.reference}`);
    if (!keys.has(c.submittedByKey) || (c.resolvedByKey && !keys.has(c.resolvedByKey)))
      throw new Error(`Complaint ${c.reference} names a user missing from the bundle.`);
    if (c.status === "RESOLVED" && (!c.resolvedAt || c.resolutionSeconds === null))
      throw new Error(`Resolved complaint ${c.reference} lacks resolution data.`);
  }
}

/**
 * Idempotent import: running it twice changes nothing the second time.
 * - Complaints are matched by reference; an existing reference is never overwritten.
 * - People with a real e-mail are matched by e-mail, or created INACTIVE with an unusable
 *   password (an Admin activates them and issues a temporary password from Users).
 * - Development/test accounts become inactive "imported" placeholders, so their shared
 *   development password never reaches production.
 * - The yearly reference counters are raised past the imported references.
 */
export async function importBundle(raw: unknown, opts: { dryRun?: boolean } = {}): Promise<ImportReport> {
  assertBundle(raw);
  const bundle = raw;
  const report: ImportReport = { complaintsCreated: [], complaintsSkipped: [], usersMatched: 0, usersCreated: 0, countersRaised: {} };
  const sites = new Map((await prisma.site.findMany()).map((s) => [s.code, s.id]));
  for (const c of bundle.complaints) if (!sites.has(c.siteCode)) throw new Error(`Unknown site code ${c.siteCode} (seed the 9 sites first).`);

  const existingRefs = new Set(
    (await prisma.complaint.findMany({ where: { reference: { in: bundle.complaints.map((c) => c.reference) } }, select: { reference: true } })).map((c) => c.reference),
  );
  const todo = bundle.complaints.filter((c) => !existingRefs.has(c.reference));
  report.complaintsSkipped = bundle.complaints.filter((c) => existingRefs.has(c.reference)).map((c) => c.reference);
  const needed = new Set(todo.flatMap((c) => [c.submittedByKey, c.resolvedByKey].filter(Boolean) as string[]));

  if (opts.dryRun) {
    report.complaintsCreated = todo.map((c) => c.reference);
    return report;
  }

  const unusableHash = await hashPassword(randomBytes(32).toString("base64url"));
  await prisma.$transaction(
    async (tx) => {
      const userIds = new Map<string, string>();
      for (const u of bundle.users.filter((x) => needed.has(x.key))) {
        const email = (u.email ?? placeholderEmail(u.key)).toLowerCase();
        const found = await tx.user.findUnique({ where: { email }, select: { id: true } });
        if (found) {
          report.usersMatched++;
          userIds.set(u.key, found.id);
          continue;
        }
        const created = await tx.user.create({
          data: {
            email,
            name: u.email ? u.name : `${u.name} (imported)`,
            role: u.role,
            siteId: u.role === "SITE_SUPERVISOR" && u.siteCode ? (sites.get(u.siteCode) ?? null) : null,
            passwordHash: unusableHash,
            isActive: false,
            mustChangePassword: true,
          },
        });
        report.usersCreated++;
        userIds.set(u.key, created.id);
      }
      for (const c of todo) {
        await tx.complaint.create({
          data: {
            reference: c.reference,
            title: c.title,
            category: c.category,
            description: c.description,
            status: c.status,
            siteId: sites.get(c.siteCode)!,
            submittedById: userIds.get(c.submittedByKey)!,
            submittedAt: new Date(c.submittedAt),
            resolvedById: c.resolvedByKey ? userIds.get(c.resolvedByKey)! : null,
            resolvedAt: c.resolvedAt ? new Date(c.resolvedAt) : null,
            resolutionSeconds: c.resolutionSeconds,
          },
        });
        report.complaintsCreated.push(c.reference);
      }
      // Keep new references unique: counter for each year >= highest imported number.
      const maxByYear = new Map<string, number>();
      for (const c of bundle.complaints) {
        const [, year, n] = c.reference.match(/^CMP-(\d{4})-(\d{5})$/)!;
        maxByYear.set(year, Math.max(maxByYear.get(year) ?? 0, Number(n)));
      }
      for (const [year, max] of maxByYear) {
        const key = `complaint-${year}`;
        const cur = await tx.counter.findUnique({ where: { key } });
        if (!cur) await tx.counter.create({ data: { key, value: max } });
        else if (cur.value < max) await tx.counter.update({ where: { key }, data: { value: max } });
        else continue;
        report.countersRaised[key] = max;
      }
    },
    { maxWait: 15_000, timeout: 120_000 },
  );
  return report;
}
