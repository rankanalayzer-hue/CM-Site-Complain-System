"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ChatListItem, DirectListItem } from "@/lib/chat";

const POLL_MS = 8000;

type Tab = "groups" | "personal";

const roleClass = (role: string) => `role-${role.toLowerCase().replace(/[^a-z]+/g, "-")}`;
const shortTime = (t: string | null) => t?.split(", ")[1]?.replace(" PKT", "") ?? "";
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

/** Chat list with two tabs: group chats and personal (one-to-one) chats. */
export default function ChatList({
  initialGroups,
  initialDirect,
  selected,
  initialTab,
  isManagement,
}: {
  initialGroups: ChatListItem[];
  initialDirect: DirectListItem[];
  selected: string | null;
  initialTab: Tab;
  isManagement: boolean;
}) {
  const [groups, setGroups] = useState(initialGroups);
  const [direct, setDirect] = useState(initialDirect);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [q, setQ] = useState("");

  useEffect(() => setTab(initialTab), [initialTab]);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const res = await fetch("/api/chat", { cache: "no-store" });
        if (!res.ok || stop) return;
        const data = await res.json();
        setGroups([...(data.shared ?? []), ...(data.own ? [data.own] : data.chats)]);
        setDirect(data.direct);
      } catch {
        /* keep last list */
      }
    };
    const t = setInterval(load, POLL_MS);
    window.addEventListener("chat:changed", load);
    return () => {
      stop = true;
      clearInterval(t);
      window.removeEventListener("chat:changed", load);
    };
  }, []);

  const term = q.trim().toLowerCase();
  const match = (s: string) => !term || s.toLowerCase().includes(term);
  const groupUnread = groups.reduce((a, c) => a + c.unread, 0);
  const directUnread = direct.reduce((a, c) => a + c.unread, 0);
  const shownGroups = groups.filter((c) => match(`${c.name} ${c.site ?? ""}`));
  const shownDirect = direct.filter((c) => match(`${c.name} ${c.role} ${c.site ?? ""}`));

  return (
    <aside className="chat-list" aria-label="Chats">
      <div className="chat-list-head">
        <h2>Chats</h2>
        <div className="chat-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "groups"} className={tab === "groups" ? "active" : ""} onClick={() => setTab("groups")}>
            Groups {groupUnread > 0 && <span className="side-badge">{groupUnread}</span>}
          </button>
          <button type="button" role="tab" aria-selected={tab === "personal"} className={tab === "personal" ? "active" : ""} onClick={() => setTab("personal")} data-testid="tab-personal">
            Personal {directUnread > 0 && <span className="side-badge">{directUnread}</span>}
          </button>
        </div>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tab === "groups" ? (isManagement ? "Search supervisor or site" : "Search") : "Search name or designation"}
          aria-label="Search chats"
        />
      </div>
      <div className="chat-list-items">
        {tab === "groups" ? (
          <>
            {shownGroups.length === 0 && <div className="chat-empty">No group chats found.</div>}
            {shownGroups.map((c) => (
              <Link
                key={c.target}
                href={c.href}
                className={`chat-row${selected === c.target ? " active" : ""}${c.target.startsWith("group:") ? " shared" : ""}`}
                data-testid="chat-row"
              >
                <span className={`avatar sm${c.target.startsWith("group:") ? " group" : ""}`}>{c.initials}</span>
                <span className="chat-row-text">
                  <span className="chat-row-top">
                    <b>{c.name}</b>
                    <small>{shortTime(c.lastMessageTime)}</small>
                  </span>
                  <small className="muted">
                    {c.target.startsWith("group:") || !isManagement ? c.site : `Group · ${c.site ?? "No site"}`}
                    {c.active ? "" : " · deactivated"}
                  </small>
                  <span className="chat-row-last">
                    <span>{c.lastMessage ?? "No messages yet"}</span>
                    {c.unread > 0 && <span className="side-badge">{c.unread}</span>}
                  </span>
                </span>
              </Link>
            ))}
          </>
        ) : (
          <>
            {shownDirect.length === 0 && <div className="chat-empty">No one found.</div>}
            {shownDirect.map((c) => (
              <Link
                key={c.userId}
                href={`/chat?dm=${c.userId}`}
                className={`chat-row${selected === `dm:${c.userId}` ? " active" : ""}`}
                data-testid="direct-row"
              >
                <span className="avatar sm">{initials(c.name)}</span>
                <span className="chat-row-text">
                  <span className="chat-row-top">
                    <b>{c.name}</b>
                    <small>{shortTime(c.lastMessageTime)}</small>
                  </span>
                  <small className={`muted ${roleClass(c.role)}`}>
                    <span className="role-tag">{c.role}</span>
                    {c.site ? ` ${c.site}` : ""}
                    {c.active ? "" : " · deactivated"}
                  </small>
                  <span className="chat-row-last">
                    <span>{c.lastMessage ?? "Start a personal chat"}</span>
                    {c.unread > 0 && <span className="side-badge">{c.unread}</span>}
                  </span>
                </span>
              </Link>
            ))}
          </>
        )}
      </div>
    </aside>
  );
}
