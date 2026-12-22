import type { ComplaintCategory, Role, Severity, SupplyType } from "@prisma/client";

export const APP_NAME = "Internal Complaint Management System";
export const APP_SHORT_NAME = "Complaints";

/** Management who act on complaints and accounts (respond, assign, actions, supervisor accounts). */
export const MANAGEMENT_ROLES: Role[] = ["ADMIN", "GM", "HR", "SENIOR_MANAGER", "DIRECTOR"];
/**
 * The whole management team, including QA. QA sees every complaint, site and report and chats with
 * everyone, but changes nothing: use MANAGEMENT_ROLES / isManagement for anything that changes data.
 */
export const MANAGEMENT_TEAM_ROLES: Role[] = [...MANAGEMENT_ROLES, "QA"];

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: "Admin",
  GM: "GM",
  HR: "HR",
  SITE_SUPERVISOR: "Site Supervisor",
  SENIOR_MANAGER: "Senior Manager",
  DIRECTOR: "Director",
  QA: "QA",
};

export const CATEGORY_LABELS: Record<ComplaintCategory, string> = {
  INTERNET_ELECTRICITY: "Internet / Electricity",
  GATEWAY_SOFTWARE: "Gateway / Software",
  POWER_OUTAGE: "Power Outage",
  TESTING_EQUIPMENT: "Testing Equipment",
  PRINTER_TONER: "Printer and Toner",
  SITE_INFRASTRUCTURE: "Site Infrastructure",
  SITE_SAFETY: "Site Safety",
  STICKERS: "Stickers",
  STOCK_SUPPLIES: "Stock / Supplies",
  OTHER: "Other",
  // Older categories, shown only on complaints submitted before the change.
  EQUIPMENT: "Equipment",
  WATER_SUPPLY: "Water Supply",
  MAINTENANCE: "Maintenance",
  ELECTRICITY: "Electricity",
  CLEANLINESS: "Cleanliness",
  SAFETY: "Safety",
};

/** The categories a supervisor can choose today, in this order. */
export const CATEGORIES: ComplaintCategory[] = [
  "INTERNET_ELECTRICITY",
  "GATEWAY_SOFTWARE",
  "POWER_OUTAGE",
  "TESTING_EQUIPMENT",
  "PRINTER_TONER",
  "SITE_INFRASTRUCTURE",
  "SITE_SAFETY",
  "STOCK_SUPPLIES",
  "STICKERS",
  "OTHER",
];

export const SUPPLY_TYPE_LABELS: Record<SupplyType, string> = { STATIONERY: "Stationery", HOUSEKEEPING: "Housekeeping" };
export const SUPPLY_TYPES = Object.keys(SUPPLY_TYPE_LABELS) as SupplyType[];

export const SEVERITY_LABELS: Record<Severity, string> = { CRITICAL: "Critical", MAJOR: "Major", MINOR: "Minor" };
export const SEVERITIES = Object.keys(SEVERITY_LABELS) as Severity[];

export function categoryLabel(category: ComplaintCategory, supplyType?: SupplyType | null): string {
  return supplyType ? `${CATEGORY_LABELS[category]}: ${SUPPLY_TYPE_LABELS[supplyType]}` : CATEGORY_LABELS[category];
}
export const ROLES = Object.keys(ROLE_LABELS) as Role[];

/** Read-only member of the management team (QA). */
export const isViewOnly = (role: Role) => role === "QA";
export function isManagementTeam(role: Role): boolean {
  return MANAGEMENT_TEAM_ROLES.includes(role);
}
export function isManagement(role: Role): boolean {
  return MANAGEMENT_ROLES.includes(role);
}

/** The nine operating sites (seeded exactly as provided). */
export const SITES = [
  { code: "QSG", area: "Bahria Town", name: "QS Galleria", address: "QS Galleria Mall, Bahria Town, Lahore" },
  { code: "FST", area: "Saddar Town", name: "Fortress Stadium", address: "Fortress Stadium, Saddar Town, Lahore" },
  { code: "CSD", area: "Lahore Cantt", name: "CSD Bedian Road", address: "CSD, Bedian Road, Lahore Cantt, Lahore" },
  { code: "RFS", area: "Lahore Cantt", name: "Rangers Filling Station", address: "Rangers Filling Station, Lahore Cantt, Lahore" },
  { code: "ZER", area: "Gulberg II", name: "Zahoor Elahi Road", address: "OTO Fuel Station, Zahoor Elahi Road, Gulberg II, Lahore" },
  { code: "BKS", area: "Ferozepur Road", name: "Bank Stop", address: "Bank Stop, Ferozepur Road, Lahore" },
  { code: "CVS", area: "Lower Mall", name: "Civil Secretariat", address: "Civil Secretariat, opposite Home Department, Lahore" },
  { code: "SHF", area: "Ravi Road", name: "Sheikh Fuels", address: "Sheikh Fuels, Ravi Road, Lahore" },
  { code: "BWP", area: "Bahawalpur", name: "Cinema Total Parco Petrol Pump", address: "Cinema Total Parco Petrol Pump, near General Bus Stand, Bahawalpur" },
] as const;
