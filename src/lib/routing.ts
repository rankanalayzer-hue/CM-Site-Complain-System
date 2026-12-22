import type { ComplaintCategory, EscalationStage, Role, Severity, SupplyType } from "@prisma/client";

/**
 * Who gets a complaint first, how severe it is, and how long each person has.
 * (Planned-changes document, sections 1, 3 and 4.)
 */

/** Internet/Electricity, Power Outage, Printer and Toner, Stock/Supplies: Senior Manager and Admin. */
const SM_AND_ADMIN: ComplaintCategory[] = ["INTERNET_ELECTRICITY", "POWER_OUTAGE", "PRINTER_TONER", "STOCK_SUPPLIES"];
/**
 * Gateway/Software, Testing Equipment, Site Infrastructure, Site Safety, Stickers, Other:
 * Senior Manager first (who may assign it on), then the GM, then the Director.
 */
const SM_ONLY: ComplaintCategory[] = [
  "GATEWAY_SOFTWARE",
  "TESTING_EQUIPMENT",
  "SITE_INFRASTRUCTURE",
  "SITE_SAFETY",
  "STICKERS",
  "OTHER",
];

export const isRoutedCategory = (c: ComplaintCategory) => SM_AND_ADMIN.includes(c) || SM_ONLY.includes(c);
/** The Senior Manager may hand these complaints to Admin, the GM or HR. */
export const isAssignableCategory = (c: ComplaintCategory) => SM_ONLY.includes(c);

/** Roles that hold a complaint at `stage` when no single person has taken it. */
export function poolRoles(category: ComplaintCategory, stage: EscalationStage): Role[] {
  if (stage === "GM") return ["GM"];
  if (stage === "DIRECTOR") return ["DIRECTOR"];
  return SM_AND_ADMIN.includes(category) ? ["SENIOR_MANAGER", "ADMIN"] : ["SENIOR_MANAGER"];
}

/** Severity fixed by the category; null for "Other" (the Senior Manager chooses it). */
export function severityFor(category: ComplaintCategory, supplyType: SupplyType | null): Severity | null {
  switch (category) {
    case "STOCK_SUPPLIES":
      return supplyType === "HOUSEKEEPING" ? "MINOR" : "MAJOR";
    case "PRINTER_TONER":
    case "SITE_SAFETY":
      return "MAJOR";
    case "SITE_INFRASTRUCTURE":
      return "MINOR";
    case "OTHER":
      return null;
    default:
      return "CRITICAL";
  }
}

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

/** How long each person has to respond, and (after responding) to resolve. */
export const TIME_LIMITS: Record<Severity, { respondMs: number; resolveMs: number }> = {
  CRITICAL: { respondMs: 20 * MIN, resolveMs: 30 * MIN },
  MAJOR: { respondMs: 60 * MIN, resolveMs: 4 * HOUR },
  MINOR: { respondMs: 90 * MIN, resolveMs: 24 * HOUR },
};

/** An "Other" complaint with no severity chosen moves to the GM after this long. */
export const UNCLASSIFIED_LIMIT_MS = 2 * HOUR;

export const nextStage = (stage: EscalationStage): EscalationStage | null =>
  stage === "FIRST" ? "GM" : stage === "GM" ? "DIRECTOR" : null;

export const STAGE_LABELS: Record<EscalationStage, string> = { FIRST: "First", GM: "GM", DIRECTOR: "Director" };

/**
 * The next deadline for whoever holds the complaint now, starting at `from`.
 * None at the Director stage (the last step) or while the GM still has to choose a severity.
 */
export function deadlineFor(
  c: { severity: Severity | null; stage: EscalationStage; respondedAt: Date | null },
  from: Date,
): Date | null {
  if (c.stage === "DIRECTOR") return null;
  if (!c.severity) return c.stage === "FIRST" ? new Date(from.getTime() + UNCLASSIFIED_LIMIT_MS) : null;
  const limits = TIME_LIMITS[c.severity];
  return new Date(from.getTime() + (c.respondedAt ? limits.resolveMs : limits.respondMs));
}
