import { Suspense } from "react";
import { requireUser, homePathFor } from "@/lib/session";
import { APP_NAME, isManagement, isManagementTeam, ROLE_LABELS } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { openCountsBySite } from "@/lib/complaints";
import { unreadCount } from "@/lib/notifications";
import { chatUnreadCount } from "@/lib/chat";
import NotificationBell from "@/components/NotificationBell";
import PushSync from "@/components/PushSync";
import FirstVisitPrompts from "@/components/FirstVisitPrompts";
import Sidebar, { MenuButton, type NavItem } from "@/components/Sidebar";

export const dynamic = "force-dynamic";

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const mgmt = isManagementTeam(user.role);

  const items: NavItem[] = mgmt
    ? [
        { href: "/dashboard", label: "Dashboard", icon: "home" },
        { href: "/notifications", label: "Inbox", icon: "inbox", match: { view: "" } },
        { href: "/chat", label: "Chat", icon: "chat", badge: "chat" },
        { href: "/notifications?view=unread", label: "Notifications", icon: "bell", badge: "unread", match: { view: "unread" } },
        { href: "/history", label: "Previous complaints", icon: "history" },
        { href: "/reports", label: "Reports", icon: "pulse" },
        ...(isManagement(user.role) ? [{ href: "/admin/users", label: "Supervisor accounts", icon: "users" } as NavItem] : []),
        { href: "/account/notifications", label: "Phone alerts", icon: "phone" },
        { href: "/account/profile", label: "My profile", icon: "user" },
      ]
    : [
        { href: "/supervisor", label: "Dashboard", icon: "home" },
        { href: "/supervisor/complaints", label: "My complaints", icon: "list" },
        { href: "/supervisor/new", label: "Request complaint", icon: "plus" },
        { href: "/notifications", label: "Notifications", icon: "bell", badge: "unread" },
        { href: "/chat", label: "Chat", icon: "chat", badge: "chat" },
        { href: "/supervisor/site", label: "My site", icon: "site" },
        { href: "/account/notifications", label: "Phone alerts", icon: "phone" },
        { href: "/account/profile", label: "My profile", icon: "user" },
      ];
  const adminItems: NavItem[] =
    user.role === "ADMIN"
      ? [
          { href: "/admin/push", label: "Push status", icon: "pulse" },
        ]
      : [];

  const [unread, chatUnread, sites, bySite] = await Promise.all([
    unreadCount(user),
    chatUnreadCount(user),
    mgmt ? prisma.site.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, area: true } }) : null,
    mgmt ? openCountsBySite(user) : null,
  ]);

  return (
    <div className="shell">
      <PushSync />
      <FirstVisitPrompts />
      <Suspense>
        <Sidebar
          items={items}
          adminItems={adminItems}
          sites={sites?.map((s) => ({ ...s, open: bySite?.get(s.id) ?? 0 }))}
          user={{ name: user.name, role: ROLE_LABELS[user.role], site: user.site?.name ?? null, initials: initials(user.name) }}
          initialUnread={unread}
          initialChatUnread={chatUnread}
          homeHref={homePathFor(user)}
        />
      </Suspense>
      <div className="shell-main">
        <header className="appbar">
          <MenuButton />
          <div className="appbar-title">
            <b>{APP_NAME}</b>
            <small>{user.site ? `${user.site.name} · ${user.site.area}` : "All sites · times in PKT"}</small>
          </div>
          <NotificationBell initial={unread} />
          <span className="appbar-user" title={`${user.name} · ${ROLE_LABELS[user.role]}`}>
            <span className="avatar sm">{initials(user.name)}</span>
            <span className="appbar-user-text">
              <b>{user.name}</b>
              <small>{ROLE_LABELS[user.role]}</small>
            </span>
          </span>
        </header>
        <main className="container">{children}</main>
      </div>
    </div>
  );
}
