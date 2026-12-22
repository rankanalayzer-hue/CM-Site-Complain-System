import { withUser, json } from "@/lib/http";

export const GET = withUser(async (_req, user) => json({ user }), { allowPendingPasswordChange: true });
