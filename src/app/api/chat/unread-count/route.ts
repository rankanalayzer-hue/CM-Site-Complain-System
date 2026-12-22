import { json, withUser } from "@/lib/http";
import { chatUnreadCount } from "@/lib/chat";

export const GET = withUser(async (_req, user) => json({ unread: await chatUnreadCount(user) }));
