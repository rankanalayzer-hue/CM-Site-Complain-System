import { json, withUser } from "@/lib/http";
import { resetPasswordWithTemp } from "@/lib/passwords";
import { formatKarachi } from "@/lib/time";
import { MANAGEMENT_ROLES } from "@/lib/constants";

// The temporary password is returned once in this response and never logged or stored in plaintext.
export const POST = withUser<{ id: string }>(
  async (_req, user, { id }) => {
    const { tempPassword, expiresAt } = await resetPasswordWithTemp(user, id);
    return json({ tempPassword, expiresAt: expiresAt.toISOString(), expiresAtDisplay: formatKarachi(expiresAt) });
  },
  { roles: MANAGEMENT_ROLES },
);
