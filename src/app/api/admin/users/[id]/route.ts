import { deleteUser, updateUser } from "@/lib/users";
import { MANAGEMENT_ROLES } from "@/lib/constants";
import { json, readJson, withUser } from "@/lib/http";

export const PATCH = withUser<{ id: string }>(
  async (req, user, { id }) => json({ user: await updateUser(user, id, await readJson(req)) }),
  { roles: MANAGEMENT_ROLES },
);

export const DELETE = withUser<{ id: string }>(async (_req, user, { id }) => json(await deleteUser(user, id)), {
  roles: MANAGEMENT_ROLES,
});
