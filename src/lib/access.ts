import type { Prisma, Role } from "@prisma/client";
import type { SessionUser } from "./auth";
import { isManagement, isManagementTeam } from "./constants";

/** Admin, the Senior Manager and QA see every complaint. */
const SEES_ALL: Role[] = ["ADMIN", "SENIOR_MANAGER", "QA"];

/**
 * The single place that decides which complaints a user may see.
 * - Admin, Senior Manager and QA (view only): every complaint.
 * - GM, HR and Director: complaints sent, assigned or escalated to them (and every older complaint
 *   from before routing existed), plus anything their role holds right now.
 * - Site Supervisor: only the site assigned to them in the database (never a site taken from the request).
 */
export function complaintScope(user: SessionUser): Prisma.ComplaintWhereInput {
  if (SEES_ALL.includes(user.role)) return {};
  if (isManagement(user.role)) {
    const heldByRole: Prisma.ComplaintWhereInput[] =
      user.role === "GM"
        ? [{ stage: "GM", assignedToId: null }]
        : user.role === "DIRECTOR"
          ? [{ stage: "DIRECTOR", assignedToId: null }]
          : [];
    return {
      OR: [
        { routed: false },
        { assignedToId: user.id },
        { events: { some: { OR: [{ toUserId: user.id }, { actorId: user.id }] } } },
        ...heldByRole,
      ],
    };
  }
  if (user.role === "SITE_SUPERVISOR" && user.siteId) return { siteId: user.siteId };
  // Unassigned supervisor or unknown role: match nothing.
  return { id: { in: [] } };
}

/** Only site supervisors mark complaints as resolved, and only the ones they submitted. Management never does. */
export const canResolveComplaints = (user: Pick<SessionUser, "role">) => user.role === "SITE_SUPERVISOR";
export const canSubmitComplaints = (user: SessionUser) => user.role === "SITE_SUPERVISOR" && !!user.siteId;
/** Admin-only: management accounts (deactivate, reset password) and Push status. */
export const canManageUsers = (user: Pick<SessionUser, "role">) => user.role === "ADMIN";
/** Site Supervisor accounts are created, edited and deleted by anyone in management. Supervisors cannot sign up. */
export const canManageSupervisorAccounts = (user: Pick<SessionUser, "role">) => isManagement(user.role);
/** Start Action / Stop Action and remarks: everyone except supervisors. */
export const canTakeAction = (user: SessionUser) => isManagement(user.role);
export const canSeeReports = (user: SessionUser) => isManagementTeam(user.role);
