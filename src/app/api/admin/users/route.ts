import { createUser, listUsers } from "@/lib/users";
import { MANAGEMENT_ROLES } from "@/lib/constants";
import { json, readJson, withUser } from "@/lib/http";

// Supervisor accounts are managed by the whole management team (see src/lib/users.ts).
export const GET = withUser(async (_req, user) => json({ users: await listUsers(user) }), { roles: MANAGEMENT_ROLES });

export const POST = withUser(
  async (req, user) => json({ user: await createUser(user, await readJson(req)) }, 201),
  { roles: MANAGEMENT_ROLES },
);
