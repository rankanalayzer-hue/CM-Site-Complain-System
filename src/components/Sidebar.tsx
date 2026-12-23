"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import LogoutButton from "./LogoutButton";
import { useUnreadCount } from "./NotificationBell";

export type NavItem = {
  href: string;
  label: string;
  icon: IconName;
  badge?: "unread" | "chat";
  /** Marks the item active only when these query params match too. */
  match?: Record<string, string>;
  /** Other paths that should highlight this item. */
  also?: string[];
};

export type SiteLink = { id: string; name: string; area: string; open: number };

type Props = {
  items: NavItem[];
  adminItems?: NavItem[];
  sites?: SiteLink[];
  user: { name: string; role: string; site: string | null; initials: string };
  initialUnread: number;
  initialChatUnread?: number;
  homeHref: string;
};

export default function Sidebar({ items, adminItems = [], sites, user, initialUnread, initialChatUnread = 0, homeHref }: Props) {
  const pathname = usePathname();
  const params = useSearchParams();
  const unread = useUnreadCount(initialUnread);
  const chatUnread = useChatUnread(initialChatUnread, pathname);
  const [open, setOpen] = useState(false);
  const [sitesOpen, setSitesOpen] = useState(false);
  const [fly, setFly] = useState<number | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Close the phone drawer after navigating; the app bar's menu button opens it.
  useEffect(() => setOpen(false), [pathname, params]);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("sidebar:open", onOpen);
    return () => window.removeEventListener("sidebar:open", onOpen);
  }, []);

  const isActive = (item: NavItem) => {
    const paths = [item.href.split("?")[0], ...(item.also ?? [])];
    if (!paths.includes(pathname)) return false;
    if (item.match) return Object.entries(item.match).every(([k, v]) => (params.get(k) ?? "") === v);
    return true;
  };
  const currentSite = pathname === "/dashboard" ? params.get("site") : null;

  const showFly = (e: React.MouseEvent<HTMLElement>) => {
    if (!window.matchMedia("(min-width: 901px) and (hover: hover)").matches) return;
    if (hideTimer.current) clearTimeout(hideTimer.current);
    const r = e.currentTarget.getBoundingClientRect();
    const h = Math.min(window.innerHeight - 24, 76 + (sites?.length ?? 0) * 52);
    setFly(Math.max(12, Math.min(r.top - 8, window.innerHeight - h - 12)));
  };
  const hideFly = () => {
    hideTimer.current = setTimeout(() => setFly(null), 160);
  };

  const link = (item: NavItem) => (
    <Link key={item.href + item.label} href={item.href} className={`side-link${isActive(item) ? " active" : ""}`}>
      <Icon name={item.icon} />
      <span className="side-label">{item.label}</span>
      {item.badge === "unread" && unread > 0 && <span className="side-badge">{unread}</span>}
      {item.badge === "chat" && chatUnread > 0 && <span className="side-badge" data-testid="chat-badge">{chatUnread}</span>}
    </Link>
  );

  return (
    <>
      <div className={`side-overlay${open ? " show" : ""}`} onClick={() => setOpen(false)} aria-hidden="true" />
      <aside className={`sidebar${open ? " open" : ""}`} aria-label="Main menu">
        <div className="side-brand">
          <Link href={homeHref} className="side-brand-link">
            <span className="side-logo">
              <img src="/brand/cm-emblem.webp" alt="" width={40} height={36} />
            </span>
            <span>
              <b>CM Services</b>
              <small>Internal Complaints</small>
            </span>
          </Link>
          <button className="side-close" type="button" aria-label="Close menu" onClick={() => setOpen(false)}>
            ×
          </button>
        </div>

        <nav className="side-nav">
          <div className="side-section">Menu</div>
          {items.slice(0, 1).map(link)}
          {sites && (
            <div className="side-group" onMouseEnter={showFly} onMouseLeave={hideFly}>
              <div className={`side-link has-sub${currentSite ? " active" : ""}`}>
                <Link href="/dashboard?status=open" className="side-sub-main">
                  <Icon name="sites" />
                  <span className="side-label">All sites</span>
                </Link>
                <button
                  type="button"
                  className={`chev${sitesOpen ? " up" : ""}`}
                  aria-label={sitesOpen ? "Hide sites" : "Show sites"}
                  aria-expanded={sitesOpen}
                  onClick={() => setSitesOpen((v) => !v)}
                >
                  <Icon name="chevron" />
                </button>
              </div>
              {sitesOpen && (
                <div className="side-sublist">
                  {sites.map((s) => (
                    <Link key={s.id} href={`/dashboard?status=open&site=${s.id}`} className={currentSite === s.id ? "active" : undefined}>
                      <span>{s.name}</span>
                      {s.open > 0 && <span className="count">{s.open}</span>}
                    </Link>
                  ))}
                </div>
              )}
              {fly !== null && (
                <div className="site-flyout" style={{ top: fly }} onMouseEnter={showFly} onMouseLeave={hideFly} role="menu">
                  <div className="site-flyout-head">
                    <b>All sites</b>
                    <span>open complaints</span>
                  </div>
                  {sites.map((s) => (
                    <Link key={s.id} href={`/dashboard?status=open&site=${s.id}`} role="menuitem" onClick={() => setFly(null)}>
                      <span className="dot" />
                      <span className="fly-name">
                        {s.name}
                        {s.area && <small>{s.area}</small>}
                      </span>
                      <span className={`count${s.open > 0 ? " hot" : ""}`}>{s.open}</span>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )}
          {items.slice(1).map(link)}
          {adminItems.length > 0 && (
            <>
              <div className="side-section">Administration</div>
              {adminItems.map(link)}
            </>
          )}
        </nav>

        <div className="side-user">
          <span className="avatar">{user.initials}</span>
          <div className="side-user-text">
            <b data-testid="whoami">{user.name}</b>
            <small>
              {user.role}
              {user.site ? ` · ${user.site}` : ""}
            </small>
          </div>
        </div>
        <div className="side-actions">
          <Link href="/account/password" className="side-mini">
            Change password
          </Link>
          <LogoutButton className="side-mini danger" />
        </div>
      </aside>
    </>
  );
}

/** Phone-only button in the app bar that slides the menu in. */
export function MenuButton() {
  return (
    <button className="menu-btn" type="button" aria-label="Open menu" onClick={() => window.dispatchEvent(new Event("sidebar:open"))}>
      <Icon name="menu" />
    </button>
  );
}

/** Unread chat messages, refreshed every 15 s and whenever a chat is opened or changes. */
function useChatUnread(initial: number, pathname: string): number {
  const [count, setCount] = useState(initial);
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const res = await fetch("/api/chat/unread-count", { cache: "no-store" });
        if (res.ok && !stopped) setCount((await res.json()).unread as number);
      } catch {
        /* offline: keep last value */
      }
    };
    load();
    const t = setInterval(load, 15000);
    window.addEventListener("focus", load);
    window.addEventListener("chat:changed", load);
    return () => {
      stopped = true;
      clearInterval(t);
      window.removeEventListener("focus", load);
      window.removeEventListener("chat:changed", load);
    };
  }, [pathname]);
  return count;
}

export type IconName =
  | "home" | "list" | "plus" | "bell" | "site" | "user" | "sites" | "inbox" | "phone" | "history"
  | "users" | "pulse" | "menu" | "chevron" | "chat";

const PATHS: Record<IconName, string> = {
  home: "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  list: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01",
  plus: "M12 5v14M5 12h14M4 4h16v16H4z",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
  site: "M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  sites: "M3 21h18M5 21V8l7-4 7 4v13M9 21v-5h6v5M9 11h.01M15 11h.01",
  inbox: "M3 13h5l1.5 3h5L16 13h5M5 5h14l2 8v6H3v-6z",
  phone: "M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18h2",
  history: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 3",
  users: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M18 14a6 6 0 0 1 4 7",
  pulse: "M3 12h4l3-8 4 16 3-8h4",
  menu: "M4 6h16M4 12h16M4 18h16",
  chevron: "M9 6l6 6-6 6",
  chat: "M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 10h8M8 13h5",
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
