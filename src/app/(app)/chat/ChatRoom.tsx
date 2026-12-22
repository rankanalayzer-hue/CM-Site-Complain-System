"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatMessageDTO, ChatThreadView } from "@/lib/chat";
import { CameraDialog, ForwardDialog, LocationDialog, MessageContent, VoiceRecorder, type Pending } from "./ChatMedia";

const POLL_MS = 4000;
const MAX_LENGTH = 2000;

type Dialog = { kind: "delete" | "pin" | "forward"; msg: ChatMessageDTO } | null;
const LIVE_UPDATE_MS = 15_000;
const DOC_ACCEPT = ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip,.mp3,.m4a,.wav,.ogg,.mp4,.mov";

const roleClass = (role: string) => `role-${role.toLowerCase().replace(/[^a-z]+/g, "-")}`;

export default function ChatRoom({
  initial,
  backHref,
}: {
  initial: ChatThreadView;
  backHref?: string;
}) {
  const apiPath = initial.apiPath;
  const [view, setView] = useState(initial);
  const [offset, setOffset] = useState(() => new Date(initial.serverNow).getTime() - Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<ChatMessageDTO | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [menuUp, setMenuUp] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [camera, setCamera] = useState(false);
  const [locating, setLocating] = useState(false);
  const [recording, setRecording] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);
  const captureRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);

  const load = useCallback(async () => {
    try {
      const res = await fetch(apiPath, { cache: "no-store" });
      if (res.status === 401) return window.location.assign("/login");
      if (!res.ok) return;
      const data = (await res.json()) as ChatThreadView;
      setOffset(new Date(data.serverNow).getTime() - Date.now());
      setView(data);
      window.dispatchEvent(new Event("chat:changed"));
    } catch {
      /* offline: keep what is on screen */
    }
  }, [apiPath]);

  // Opening the chat marked it read: refresh the unread badges.
  useEffect(() => {
    window.dispatchEvent(new Event("chat:changed"));
  }, []);

  useEffect(() => {
    const t = setInterval(load, POLL_MS);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", load);
    };
  }, [load]);

  // A one-second clock, so "Edit" disappears exactly when the minute is over.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const serverNow = now + offset;
  const canEdit = (m: ChatMessageDTO) => !!m.editableUntil && new Date(m.editableUntil).getTime() > serverNow;
  const canDeleteAll = (m: ChatMessageDTO) =>
    !!m.deletableForEveryoneUntil && new Date(m.deletableForEveryoneUntil).getTime() > serverNow;

  // Stay at the bottom when new messages arrive, unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [view.messages]);
  const onScroll = () => {
    const el = listRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  // If the edit minute runs out while typing, stop editing.
  useEffect(() => {
    if (editing && !canEdit(editing)) {
      setEditing(null);
      setText("");
      setError("The 1-minute edit time is over.");
    }
  });

  useEffect(() => {
    if (!attachOpen) return;
    const close = () => setAttachOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [attachOpen]);

  // Free the preview of a photo that was not sent.
  useEffect(() => () => void (pending?.previewUrl && URL.revokeObjectURL(pending.previewUrl)), [pending]);

  // Live location: while this chat is open, the sender's position is sent every 15 seconds until sharing ends.
  const liveIds = view.messages
    .filter((m) => m.mine && m.location?.live)
    .map((m) => m.id)
    .join(",");
  useEffect(() => {
    if (!liveIds || !navigator.geolocation) return;
    const ids = liveIds.split(",");
    let lastSent = 0;
    const watch = navigator.geolocation.watchPosition(
      (pos) => {
        if (Date.now() - lastSent < LIVE_UPDATE_MS) return;
        lastSent = Date.now();
        for (const id of ids)
          void fetch(`/api/chat/messages/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "location", lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
          }).catch(() => {});
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 10_000 },
    );
    return () => navigator.geolocation.clearWatch(watch);
  }, [liveIds]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menu]);

  async function call(url: string, init: RequestInit): Promise<boolean> {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
      if (res.status === 401) {
        window.location.assign("/login");
        return false;
      }
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Something went wrong.");
        await load();
        return false;
      }
      await load();
      return true;
    } catch {
      setError("Could not reach the server. Check your connection.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Sends a photo, document or voice message (multipart upload). */
  async function upload(file: Blob, name: string, extra: Record<string, string> = {}): Promise<boolean> {
    setError(null);
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file, name);
      for (const [k, v] of Object.entries(extra)) form.append(k, v);
      const res = await fetch(apiPath, { method: "POST", body: form });
      if (res.status === 401) {
        window.location.assign("/login");
        return false;
      }
      if (!res.ok) {
        setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Could not send the file.");
        return false;
      }
      stick.current = true;
      await load();
      return true;
    } catch {
      setError("Could not reach the server. Check your connection.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const choose = (file: File | undefined | null, fromCamera = false) => {
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) return setError("Files can be at most 16 MB.");
    const image = file.type.startsWith("image/");
    setPending({ file, name: file.name || (fromCamera ? "camera.jpg" : "file"), previewUrl: image ? URL.createObjectURL(file) : null, image });
    setEditing(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const sendLocation = async (liveMinutes: number | null) => {
    setLocating(false);
    if (!navigator.geolocation) return setError("This device cannot share its location.");
    setNotice("Finding your location…");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        setNotice(null);
        stick.current = true;
        await call(apiPath, {
          method: "POST",
          body: JSON.stringify({
            location: { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy, liveMinutes },
          }),
        });
      },
      (err) => {
        setNotice(null);
        setError(
          err.code === err.PERMISSION_DENIED
            ? "Location permission is blocked. Allow location for this site in the browser settings."
            : "Could not find your location. Try again.",
        );
      },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 },
    );
  };

  const stopLive = (m: ChatMessageDTO) =>
    call(`/api/chat/messages/${m.id}`, { method: "PATCH", body: JSON.stringify({ action: "stopLive" }) });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (pending && !editing) {
      if (busy) return;
      if (await upload(pending.file, pending.name, { body })) {
        setPending(null);
        setText("");
      }
      return;
    }
    if (!body || busy) return;
    stick.current = true;
    const ok = editing
      ? await call(`/api/chat/messages/${editing.id}`, { method: "PATCH", body: JSON.stringify({ action: "edit", body }) })
      : await call(apiPath, { method: "POST", body: JSON.stringify({ body }) });
    if (ok) {
      setText("");
      setEditing(null);
    }
  }

  const startEdit = (m: ChatMessageDTO) => {
    setEditing(m);
    setText(m.body ?? "");
    setMenu(null);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };
  const pin = async (m: ChatMessageDTO, duration: string) => {
    setDialog(null);
    await call(`/api/chat/messages/${m.id}`, { method: "PATCH", body: JSON.stringify({ action: "pin", duration }) });
  };
  const unpin = async (m: ChatMessageDTO) => {
    setMenu(null);
    await call(`/api/chat/messages/${m.id}`, { method: "PATCH", body: JSON.stringify({ action: "unpin" }) });
  };
  const remove = async (m: ChatMessageDTO, scope: "me" | "everyone") => {
    setDialog(null);
    if (editing?.id === m.id) {
      setEditing(null);
      setText("");
    }
    await call(`/api/chat/messages/${m.id}?for=${scope}`, { method: "DELETE" });
  };
  const jumpTo = (id: string) => {
    const el = document.getElementById(`msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1400);
  };

  const readOnly = view.readOnly;
  const direct = view.kind === "direct";
  let lastDay = "";

  return (
    <div className="chat-room" data-testid="chat-room">
      <div className={`chat-head${direct ? " direct" : ""}`}>
        {backHref && (
          <a href={backHref} className="btn secondary small chat-back" aria-label="Back to chats">
            ←
          </a>
        )}
        <span className="avatar">{view.initials}</span>
        <div className="chat-head-text">
          <b>{view.title}</b>
          <small>{view.subtitle}</small>
        </div>
      </div>

      {view.pinned.length > 0 && (
        <div className="chat-pins" data-testid="chat-pins">
          {view.pinned.map((p) => (
            <button key={p.id} type="button" className="chat-pin" onClick={() => jumpTo(p.id)} title="Go to message">
              <span className="pin-ico" aria-hidden="true">📌</span>
              <span className="chat-pin-text">
                <b>
                  {p.senderRole}
                  {p.mine ? " (You)" : ` · ${p.senderName}`}:
                </b>{" "}
                {p.body}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="chat-messages" ref={listRef} onScroll={onScroll}>
        {view.messages.length === 0 && (
          <div className="chat-empty">
            {direct
              ? `No messages yet. This is a personal chat: only you and ${view.peer?.name ?? "this person"} can see it.`
              : view.target.startsWith("group:")
                ? `No messages yet. ${view.subtitle.replace(/^Group · /, "")} see this group.`
                : "No messages yet. Admin, Senior Manager, GM and HR see this group chat; other supervisors never do."}
          </div>
        )}
        {view.messages.map((m) => {
          const day = m.time.split(",")[0] ?? "";
          const showDay = day !== lastDay;
          lastDay = day;
          const editable = canEdit(m);
          const deletable = canDeleteAll(m);
          return (
            <div key={m.id}>
              {showDay && <div className="chat-day">{day}</div>}
              <div id={`msg-${m.id}`} className={`chat-msg${m.mine ? " mine" : ""}${m.deleted ? " deleted" : ""}`}>
                <div className={`bubble ${roleClass(m.senderRole)}`}>
                  <div className="bubble-from">
                    <span className="role-tag">{m.senderRole}</span>
                    <span>{m.mine ? "You" : m.senderName}</span>
                    {m.pinned && <span className="pinned-tag" title="Pinned">📌</span>}
                  </div>
                  {m.forwarded && <div className="bubble-forwarded">↪ Forwarded</div>}
                  <div className="bubble-body">
                    {m.deleted ? (
                      <i>🚫 {m.mine ? "You deleted this message" : "This message was deleted"}</i>
                    ) : (
                      <MessageContent m={m} serverNow={serverNow} onStopLive={() => stopLive(m)} />
                    )}
                  </div>
                  <div className="bubble-meta">
                    {m.edited && <span>Edited · </span>}
                    {m.time.split(", ").slice(1).join(", ") || m.time}
                  </div>
                  <button
                    type="button"
                    className="bubble-menu-btn"
                    aria-label="Message options"
                    onClick={(e) => {
                      e.stopPropagation();
                      const box = listRef.current?.getBoundingClientRect();
                      setMenuUp(!!box && e.currentTarget.getBoundingClientRect().bottom > box.bottom - 150);
                      setMenu(menu === m.id ? null : m.id);
                    }}
                  >
                    ⌄
                  </button>
                  {menu === m.id && (
                    <div className={`bubble-menu${menuUp ? " up" : ""}`} role="menu" onClick={(e) => e.stopPropagation()}>
                      {editable && !readOnly && (
                        <button type="button" role="menuitem" onClick={() => startEdit(m)}>
                          Edit
                        </button>
                      )}
                      {!m.deleted && (
                        <button type="button" role="menuitem" onClick={() => (setMenu(null), setDialog({ kind: "forward", msg: m }))}>
                          Forward
                        </button>
                      )}
                      {m.file && (
                        <a role="menuitem" href={`${m.file.url}?download=1`} onClick={() => setMenu(null)}>
                          Download
                        </a>
                      )}
                      {!m.deleted &&
                        (m.pinned ? (
                          <button type="button" role="menuitem" onClick={() => unpin(m)}>
                            Unpin
                          </button>
                        ) : (
                          <button type="button" role="menuitem" onClick={() => (setMenu(null), setDialog({ kind: "pin", msg: m }))}>
                            Pin
                          </button>
                        ))}
                      <button type="button" role="menuitem" onClick={() => (setMenu(null), setDialog({ kind: "delete", msg: m }))}>
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {error && <div className="alert error chat-error">{error}</div>}

      {readOnly ? (
        <div className="chat-readonly">{view.readOnlyReason}</div>
      ) : (
        <form className="chat-compose" onSubmit={submit}>
          {editing && (
            <div className="chat-editing">
              <span>
                Editing message · {Math.max(0, Math.ceil((new Date(editing.editableUntil!).getTime() - serverNow) / 1000))}s
                left
              </span>
              <button type="button" className="link-btn" onClick={() => (setEditing(null), setText(""))}>
                Cancel
              </button>
            </div>
          )}
          {notice && <div className="chat-editing">{notice}</div>}
          {pending && !editing && (
            <div className="chat-pending">
              {pending.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={pending.previewUrl} alt="Photo to send" />
              ) : (
                <span className="file-ico" aria-hidden="true">📄</span>
              )}
              <span className="chat-pending-name">
                <b>{pending.image ? "Photo" : pending.name}</b>
                <small>{(pending.file.size / 1024 / 1024).toFixed(2)} MB · add a caption below (optional)</small>
              </span>
              <button type="button" className="link-btn" onClick={() => setPending(null)}>
                Remove
              </button>
            </div>
          )}
          {recording ? (
            <VoiceRecorder
              onCancel={() => setRecording(false)}
              onError={(msg) => (setRecording(false), setError(msg))}
              onDone={async (blob, seconds, ext) => {
                setRecording(false);
                await upload(blob, `voice-message.${ext}`, { voice: "1", durationSec: String(seconds) });
              }}
            />
          ) : (
          <div className="chat-compose-row">
            {!editing && (
              <div className="attach-wrap">
                <button
                  type="button"
                  className="icon-btn attach-btn"
                  aria-label="Attach"
                  title="Camera, photos, documents, location"
                  aria-expanded={attachOpen}
                  onClick={(e) => (e.stopPropagation(), setAttachOpen(!attachOpen))}
                >
                  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21.4 11.1l-8.5 8.5a5.5 5.5 0 01-7.8-7.8l8.5-8.5a3.7 3.7 0 015.2 5.2l-8.5 8.5a1.8 1.8 0 01-2.6-2.6l7.8-7.8" />
                  </svg>
                </button>
                {attachOpen && (
                  <div className="attach-menu" role="menu" onClick={(e) => e.stopPropagation()}>
                    <button type="button" role="menuitem" onClick={() => (setAttachOpen(false), setCamera(true))}>
                      <span className="att-ico cam">📷</span> Camera
                    </button>
                    <button type="button" role="menuitem" onClick={() => (setAttachOpen(false), galleryRef.current?.click())}>
                      <span className="att-ico gal">🖼️</span> Photos from gallery
                    </button>
                    <button type="button" role="menuitem" onClick={() => (setAttachOpen(false), docRef.current?.click())}>
                      <span className="att-ico doc">📄</span> Document
                    </button>
                    <button type="button" role="menuitem" onClick={() => (setAttachOpen(false), setLocating(true))}>
                      <span className="att-ico loc">📍</span> Location
                    </button>
                  </div>
                )}
                <input ref={galleryRef} type="file" accept="image/*" hidden onChange={(e) => (choose(e.target.files?.[0]), (e.target.value = ""))} />
                <input ref={docRef} type="file" accept={DOC_ACCEPT} hidden onChange={(e) => (choose(e.target.files?.[0]), (e.target.value = ""))} />
                <input
                  ref={captureRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  hidden
                  onChange={(e) => (choose(e.target.files?.[0], true), (e.target.value = ""))}
                />
              </div>
            )}
            <textarea
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              placeholder={pending ? "Add a caption (optional)" : "Type a message"}
              rows={1}
              maxLength={MAX_LENGTH}
              aria-label="Message"
            />
            {!editing && !pending && !text.trim() ? (
              <button type="button" className="btn mic-btn" aria-label="Record a voice message" title="Record a voice message" onClick={() => setRecording(true)} disabled={busy}>
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="9" y="2" width="6" height="12" rx="3" />
                  <path d="M5 10a7 7 0 0014 0M12 17v4M8 21h8" />
                </svg>
              </button>
            ) : (
              <button className="btn" type="submit" disabled={busy || (!text.trim() && !(pending && !editing))}>
                {editing ? "Save" : busy && pending ? "Sending…" : "Send"}
              </button>
            )}
          </div>
          )}
        </form>
      )}

      {camera && (
        <CameraDialog
          onClose={() => setCamera(false)}
          onFallback={() => (setCamera(false), captureRef.current?.click())}
          onPhoto={(file) => (setCamera(false), choose(file, true))}
        />
      )}
      {locating && <LocationDialog onClose={() => setLocating(false)} onSend={sendLocation} />}
      {dialog?.kind === "forward" && (
        <ForwardDialog
          msg={dialog.msg}
          exclude={view.target}
          onClose={() => setDialog(null)}
          onDone={(n) => {
            setDialog(null);
            setNotice(`Forwarded to ${n} chat${n === 1 ? "" : "s"}.`);
            setTimeout(() => setNotice(null), 3000);
            window.dispatchEvent(new Event("chat:changed"));
          }}
        />
      )}
      {dialog && dialog.kind !== "forward" && (
        <div className="chat-dialog-wrap" onClick={() => setDialog(null)}>
          <div className="chat-dialog" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            {dialog.kind === "delete" ? (
              <>
                <h3>Delete message?</h3>
                {canDeleteAll(dialog.msg) && (
                  <button type="button" className="btn danger" onClick={() => remove(dialog.msg, "everyone")}>
                    Delete for everyone
                  </button>
                )}
                <button type="button" className="btn secondary" onClick={() => remove(dialog.msg, "me")}>
                  Delete for me
                </button>
                <button type="button" className="link-btn" onClick={() => setDialog(null)}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                <h3>Keep pinned for</h3>
                <p className="muted small">Up to 3 messages can be pinned; a new pin replaces the oldest.</p>
                {[
                  ["24h", "24 hours"],
                  ["7d", "7 days"],
                  ["30d", "30 days"],
                ].map(([v, label]) => (
                  <button key={v} type="button" className="btn secondary" onClick={() => pin(dialog.msg, v)}>
                    {label}
                  </button>
                ))}
                <button type="button" className="link-btn" onClick={() => setDialog(null)}>
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
