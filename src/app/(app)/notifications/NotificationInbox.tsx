"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { NotificationDTO } from "@/lib/notifications";

const POLL_MS = 15000;

const TYPES: Record<string, { ico: string; label: string }> = {
  COMPLAINT_SUBMITTED: { ico: "📋", label: "New complaint" },
  COMPLAINT_RESOLVED: { ico: "✅", label: "Resolved" },
  COMPLAINT_ASSIGNED: { ico: "👉", label: "Assigned to you" },
  COMPLAINT_ESCALATED: { ico: "⬆️", label: "Escalated" },
  GOOGLE_REVIEW: { ico: "⭐", label: "Google review" },
};

const dayOf = (d: Date) => d.toLocaleDateString("en-GB", { timeZone: "Asia/Karachi", day: "2-digit", month: "short", year: "numeric" });

/** "Today", "Yesterday" or the date, in Pakistan time. */
function dayLabel(display: string): string {
  const day = display.split(",")[0] ?? display;
  const now = new Date();
  if (day === dayOf(now)) return "Today";
  if (day === dayOf(new Date(now.getTime() - 86400000))) return "Yesterday";
  return day;
}

export default function NotificationInbox({
  initialItems,
  initialUnread,
  unreadOnly = false,
  title = "Inbox",
  hint,
}: {
  initialItems: NotificationDTO[];
  initialUnread: number;
  unreadOnly?: boolean;
  title?: string;
  hint?: string;
}) {
  const [items, setItems] = useState(initialItems);
  const [unread, setUnread] = useState(initialUnread);

  const load = useCallback(async () => {
    try {
      const res = await fetch(unreadOnly ? "/api/notifications?view=unread" : "/api/notifications", { cache: "no-store" });
      if (res.status === 401) return window.location.assign("/login");
      if (!res.ok) return;
      const data = await res.json();
      setItems(data.notifications);
      setUnread(data.unread);
    } catch {
      /* keep last state */
    }
  }, [unreadOnly]);

  useEffect(() => {
    const t = setInterval(load, POLL_MS);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", load);
    };
  }, [load]);

  async function markAll() {
    await fetch("/api/notifications/read-all", { method: "POST" });
    await load();
    window.dispatchEvent(new Event("notifications:changed"));
  }

  let lastDay = "";

  return (
    <div className="nx-page">
      <div className="nx-hero">
        <div className="nx-hero-text">
          <p className="nx-eyebrow">{unreadOnly ? "Notifications" : "Inbox"}</p>
          <h1>{title}</h1>
          <div className="nx-sub">Refreshes automatically{hint ? ` · ${hint}` : ""}</div>
          <div className="nx-tabs">
            <Link href="/notifications" className={unreadOnly ? "" : "active"}>
              All
            </Link>
            <Link href="/notifications?view=unread" className={unreadOnly ? "active" : ""}>
              Unread {unread > 0 && <span className="nx-tab-count">{unread}</span>}
            </Link>
          </div>
        </div>
        <div className="nx-hero-side">
          <div className="nx-count">
            <span className="nx-bell" aria-hidden="true">
              🔔
            </span>
            <b>{unread}</b>
            <small>unread</small>
          </div>
          <button className="btn nx-markall" onClick={markAll} disabled={unread === 0}>
            ✓ Mark all as read
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="card nx-empty">
          <div className="nx-empty-ico">🎉</div>
          <h2>{unreadOnly ? "You're all caught up." : "No notifications yet."}</h2>
          <p className="muted">New complaints, assignments, escalations and resolutions will appear here.</p>
        </div>
      ) : (
        <ul className="notif-list nx-list" data-testid="notif-list">
          {items.map((n) => {
            const t = TYPES[n.type] ?? { ico: "🔔", label: "Notice" };
            const day = dayLabel(n.createdAtDisplay);
            const showDay = day !== lastDay;
            lastDay = day;
            const time = n.createdAtDisplay.split(", ").slice(1).join(", ") || n.createdAtDisplay;
            return (
              <li key={n.id} className={`${n.read ? "" : "unread "}type-${n.type}`}>
                {showDay && (
                  <div className="nx-day" suppressHydrationWarning>
                    {day}
                  </div>
                )}
                <Link href={n.link} className="nx-item">
                  <span className="nx-ico" aria-hidden="true">
                    {t.ico}
                  </span>
                  <span className="nx-body">
                    <span className="nx-top">
                      <span className="nx-type">{t.label}</span>
                      {!n.read && <span className="nx-new">New</span>}
                      <span className="nx-time">{time}</span>
                    </span>
                    <span className="t">{n.title}</span>
                    <span className="nx-msg">{n.message}</span>
                    {n.siteName && <span className="nx-site">📍 {n.siteName}</span>}
                  </span>
                  <span className="nx-arrow" aria-hidden="true">
                    ›
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
