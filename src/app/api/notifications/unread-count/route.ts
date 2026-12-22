import { unreadCount } from "@/lib/notifications";
import { json, withUser } from "@/lib/http";

export const GET = withUser(async (_req, user) => json({ unread: await unreadCount(user) }));
