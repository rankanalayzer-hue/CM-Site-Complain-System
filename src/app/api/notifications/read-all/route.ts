import { markAllNotificationsRead } from "@/lib/notifications";
import { json, withUser } from "@/lib/http";

export const POST = withUser(async (_req, user) => json({ marked: await markAllNotificationsRead(user) }));
