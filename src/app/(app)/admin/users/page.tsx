import { requireUser } from "@/lib/session";
import { listUsers } from "@/lib/users";
import { MANAGEMENT_ROLES, ROLE_LABELS, ROLES } from "@/lib/constants";
import UserAdmin from "./UserAdmin";

export default async function AdminUsersPage() {
  const admin = await requireUser(MANAGEMENT_ROLES);
  const users = await listUsers(admin);
  return (
    <UserAdmin
      currentUserId={admin.id}
      isAdmin={admin.role === "ADMIN"}
      users={users.map((u) => ({ ...u, createdAt: u.createdAt.toISOString() }))}
      roles={ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
    />
  );
}
