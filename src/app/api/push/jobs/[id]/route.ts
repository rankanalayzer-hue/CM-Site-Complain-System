import { json, withUser } from "@/lib/http";
import { getOwnJobStatus } from "@/lib/push/subscriptions";

export const GET = withUser<{ id: string }>(async (_req, user, { id }) => json({ job: await getOwnJobStatus(user, id) }));
