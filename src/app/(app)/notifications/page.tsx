import { requireUser } from "@/lib/session";
import { isManagementTeam } from "@/lib/constants";
import { listNotifications, unreadCount } from "@/lib/notifications";
import NotificationInbox from "./NotificationInbox";

type SP = Promise<{ view?: string }>;

/**
 * Everyone sees only their own notifications: management gets new complaints,
 * a supervisor gets "resolved" notices for complaints they submitted.
 */
export default async function NotificationsPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const unreadOnly = (await searchParams).view === "unread";
  const [items, unread] = await Promise.all([listNotifications(user, 50, { unreadOnly }), unreadCount(user)]);
  return (
    <NotificationInbox
      key={unreadOnly ? "unread" : "all"}
      initialItems={items}
      initialUnread={unread}
      unreadOnly={unreadOnly}
      title={unreadOnly ? "New notifications" : isManagementTeam(user.role) ? "Inbox" : "Notifications"}
      hint={
        isManagementTeam(user.role)
          ? "New complaints from every site."
          : "You are told here when a complaint you submitted is resolved."
      }
    />
  );
}
