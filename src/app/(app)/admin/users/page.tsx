import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { listUsers } from "@/lib/users";
import { MANAGEMENT_ROLES, ROLE_LABELS, ROLES } from "@/lib/constants";
import UserAdmin from "./UserAdmin";

export default async function AdminUsersPage() {
  const admin = await requireUser(MANAGEMENT_ROLES);
  const [users, sites] = await Promise.all([
    listUsers(admin),
    prisma.site.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return (
    <UserAdmin
      currentUserId={admin.id}
      isAdmin={admin.role === "ADMIN"}
      users={users.map((u) => ({ ...u, createdAt: u.createdAt.toISOString() }))}
      sites={sites}
      roles={ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
    />
  );
}
