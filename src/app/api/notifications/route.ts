import { listNotifications, unreadCount } from "@/lib/notifications";
import { json, withUser } from "@/lib/http";

export const GET = withUser(async (req, user) => {
  const unreadOnly = req.nextUrl.searchParams.get("view") === "unread";
  const [notifications, unread] = await Promise.all([listNotifications(user, 50, { unreadOnly }), unreadCount(user)]);
  return json({ notifications, unread });
});
