"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

const POLL_MS = 15000;
const COUNT_EVENT = "notifications:count";

/** The latest unread count, published by the bell's polling (one poller for the whole page). */
export function useUnreadCount(initial: number): number {
  const [count, setCount] = useState(initial);
  useEffect(() => {
    const on = (e: Event) => setCount((e as CustomEvent<number>).detail);
    window.addEventListener(COUNT_EVENT, on);
    return () => window.removeEventListener(COUNT_EVENT, on);
  }, []);
  return count;
}

/** Unread badge that refreshes automatically while the app is open. */
export default function NotificationBell({ initial }: { initial: number }) {
  const [count, setCount] = useState(initial);
  const pathname = usePathname();

  useEffect(() => {
    let stopped = false;
    async function load() {
      try {
        const res = await fetch("/api/notifications/unread-count", { cache: "no-store" });
        if (res.status === 401) return window.location.assign("/login");
        if (res.ok && !stopped) {
          const n = (await res.json()).unread as number;
          setCount(n);
          window.dispatchEvent(new CustomEvent(COUNT_EVENT, { detail: n }));
        }
      } catch {
        /* offline: keep last value */
      }
    }
    load();
    const t = setInterval(load, POLL_MS);
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    window.addEventListener("notifications:changed", onFocus);
    return () => {
      stopped = true;
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("notifications:changed", onFocus);
    };
  }, [pathname]);

  return (
    <a href="/notifications" className="bell" aria-label={`Notifications, ${count} unread`} data-testid="bell">
      <svg className="ico" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0" />
      </svg>
      {count > 0 && <span className="badge" data-testid="unread-badge">{count}</span>}
    </a>
  );
}
