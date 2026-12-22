"use client";

import { useEffect, useRef, useState } from "react";
import type { ChatListItem, ChatMessageDTO, DirectListItem } from "@/lib/chat";

export type Pending = { file: File; name: string; previewUrl: string | null; image: boolean };

const fmtSize = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fmtDur = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const shortTime = (t: string) => t.split(", ")[1]?.replace(" PKT", "") ?? t;

function docIcon(name: string, type: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (type === "application/pdf" || ext === "pdf") return { label: "PDF", cls: "pdf" };
  if (["doc", "docx"].includes(ext)) return { label: "DOC", cls: "word" };
  if (["xls", "xlsx", "csv"].includes(ext)) return { label: "XLS", cls: "excel" };
  if (["ppt", "pptx"].includes(ext)) return { label: "PPT", cls: "ppt" };
  if (type.startsWith("audio/")) return { label: "AUD", cls: "audio" };
  if (type.startsWith("video/")) return { label: "VID", cls: "video" };
  if (type.startsWith("image/")) return { label: "IMG", cls: "image" };
  return { label: ext.slice(0, 4).toUpperCase() || "FILE", cls: "other" };
}

/** The inside of a chat bubble: text, photo, document, voice message or map. */
export function MessageContent({ m, serverNow, onStopLive }: { m: ChatMessageDTO; serverNow: number; onStopLive: () => void }) {
  const caption = m.body ? <div className="bubble-caption">{m.body}</div> : null;

  if (m.location) {
    const { lat, lng } = m.location;
    const d = 0.004;
    const embed = `https://www.openstreetmap.org/export/embed.html?bbox=${lng - d}%2C${lat - d * 0.6}%2C${lng + d}%2C${lat + d * 0.6}&layer=mapnik&marker=${lat}%2C${lng}`;
    const live = m.location.live && !!m.location.liveUntil && new Date(m.location.liveUntil).getTime() > serverNow;
    const wasLive = m.kind === "LIVE_LOCATION";
    return (
      <div className="msg-map">
        <iframe src={embed} title="Location on map" loading="lazy" referrerPolicy="no-referrer" />
        <div className="msg-map-foot">
          <span>
            {wasLive ? (
              live ? (
                <span className="live-dot">Live location · until {new Date(m.location.liveUntil!).toLocaleTimeString("en-US", { timeZone: "Asia/Karachi", hour: "numeric", minute: "2-digit" })}</span>
              ) : (
                <b>Live location ended</b>
              )
            ) : (
              <b>📍 Location</b>
            )}
            <small>
              Updated {shortTime(m.location.time)}
              {m.location.accuracy ? ` · within ${m.location.accuracy} m` : ""}
            </small>
          </span>
          <a href={`https://www.google.com/maps?q=${lat},${lng}`} target="_blank" rel="noopener noreferrer" className="btn small">
            Open in Maps
          </a>
        </div>
        {live && m.mine && (
          <button type="button" className="btn danger small stop-live" onClick={onStopLive}>
            Stop sharing
          </button>
        )}
      </div>
    );
  }

  if (m.file) {
    if (m.kind === "VOICE") {
      return (
        <div className="msg-voice">
          <span className="voice-ico" aria-hidden="true">🎤</span>
          <audio controls preload="metadata" src={m.file.url} />
          {m.file.durationSec ? <small>{fmtDur(m.file.durationSec)}</small> : null}
        </div>
      );
    }
    if (m.file.inline) {
      return (
        <>
          <a href={m.file.url} target="_blank" rel="noopener noreferrer" className="msg-photo">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={m.file.url} alt={m.body || "Photo"} loading="lazy" />
          </a>
          {caption}
        </>
      );
    }
    if (m.file.type.startsWith("audio/")) {
      return (
        <>
          <div className="msg-voice">
            <audio controls preload="metadata" src={m.file.url} />
          </div>
          {caption}
        </>
      );
    }
    const ic = docIcon(m.file.name, m.file.type);
    return (
      <>
        <a className="msg-doc" href={`${m.file.url}?download=1`}>
          <span className={`doc-ico ${ic.cls}`}>{ic.label}</span>
          <span className="msg-doc-text">
            <b>{m.file.name}</b>
            <small>{fmtSize(m.file.size)} · Download</small>
          </span>
        </a>
        {caption}
      </>
    );
  }
  return <>{m.body}</>;
}

/** Records a voice message with the microphone. */
export function VoiceRecorder({
  onCancel,
  onDone,
  onError,
}: {
  onCancel: () => void;
  onDone: (blob: Blob, seconds: number, ext: string) => void;
  onError: (msg: string) => void;
}) {
  const [secs, setSecs] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const send = useRef(false);
  const started = useRef(0);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
        return onError("This browser cannot record voice messages.");
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        return onError("Microphone permission is blocked. Allow the microphone for this site in the browser settings.");
      }
      if (cancelled) return stream.getTracks().forEach((t) => t.stop());
      const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t));
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      r.onstop = () => {
        stream?.getTracks().forEach((t) => t.stop());
        if (!send.current) return;
        const mime = (r.mimeType || "audio/webm").split(";")[0]!;
        const blob = new Blob(chunks.current, { type: mime });
        const ext = mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm";
        onDone(blob, Math.max(1, Math.round((Date.now() - started.current) / 1000)), ext);
      };
      started.current = Date.now();
      r.start(250);
      rec.current = r;
    })();
    const t = setInterval(() => started.current && setSecs(Math.floor((Date.now() - started.current) / 1000)), 250);
    return () => {
      cancelled = true;
      clearInterval(t);
      if (rec.current?.state === "recording") rec.current.stop();
      stream?.getTracks().forEach((tr) => tr.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A voice message is at most 5 minutes.
  useEffect(() => {
    if (secs >= 300 && rec.current?.state === "recording") {
      send.current = true;
      rec.current.stop();
    }
  }, [secs]);

  return (
    <div className="chat-recording" role="status">
      <span className="rec-dot" aria-hidden="true" />
      <b>Recording {fmtDur(secs)}</b>
      <span className="spacer" />
      <button type="button" className="btn secondary small" onClick={() => (rec.current?.state === "recording" ? rec.current.stop() : null, onCancel())}>
        Cancel
      </button>
      <button
        type="button"
        className="btn small"
        disabled={!rec.current && secs === 0}
        onClick={() => {
          send.current = true;
          if (rec.current?.state === "recording") rec.current.stop();
        }}
      >
        Send
      </button>
    </div>
  );
}

/** Opens the camera inside the page and takes a photo (no gallery needed). */
export function CameraDialog({ onClose, onPhoto, onFallback }: { onClose: () => void; onPhoto: (f: File) => void; onFallback: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    setReady(false);
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) return onFallback();
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1920 } }, audio: false });
      } catch (e) {
        const denied = e instanceof DOMException && e.name === "NotAllowedError";
        return setError(denied ? "Camera permission is blocked. Allow the camera for this site in the browser settings." : "No camera was found on this device.");
      }
      if (stop || !video.current) return stream.getTracks().forEach((t) => t.stop());
      video.current.srcObject = stream;
      await video.current.play().catch(() => {});
      setReady(true);
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing]);

  const snap = () => {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    c.toBlob((b) => b && onPhoto(new File([b], `camera-${Date.now()}.jpg`, { type: "image/jpeg" })), "image/jpeg", 0.88);
  };

  return (
    <div className="chat-dialog-wrap" onClick={onClose}>
      <div className="camera-dialog" role="dialog" aria-modal="true" aria-label="Camera" onClick={(e) => e.stopPropagation()}>
        {error ? (
          <div className="camera-error">
            <p>{error}</p>
            <button type="button" className="btn secondary" onClick={onFallback}>
              Use the device camera app
            </button>
          </div>
        ) : (
          <video ref={video} playsInline muted />
        )}
        <div className="camera-bar">
          <button type="button" className="btn secondary small" onClick={onClose}>
            Close
          </button>
          <button type="button" className="shutter" aria-label="Take photo" onClick={snap} disabled={!ready} />
          <button type="button" className="btn secondary small" onClick={() => setFacing(facing === "user" ? "environment" : "user")} disabled={!!error}>
            Switch
          </button>
        </div>
      </div>
    </div>
  );
}

export function LocationDialog({ onClose, onSend }: { onClose: () => void; onSend: (liveMinutes: number | null) => void }) {
  return (
    <div className="chat-dialog-wrap" onClick={onClose}>
      <div className="chat-dialog" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h3>Share location</h3>
        <button type="button" className="btn" onClick={() => onSend(null)}>
          📍 Send your current location
        </button>
        <p className="muted small">Live location keeps updating on the map while this chat is open on your phone.</p>
        {[
          [15, "Live location · 15 minutes"],
          [60, "Live location · 1 hour"],
          [480, "Live location · 8 hours"],
        ].map(([m, label]) => (
          <button key={m} type="button" className="btn secondary" onClick={() => onSend(m as number)}>
            {label}
          </button>
        ))}
        <button type="button" className="link-btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

type Target = { target: string; name: string; sub: string; group: boolean };

/** Choose one or more chats to forward a message to. */
export function ForwardDialog({
  msg,
  exclude,
  onClose,
  onDone,
}: {
  msg: ChatMessageDTO;
  exclude: string;
  onClose: () => void;
  onDone: (n: number) => void;
}) {
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const data = (await (await fetch("/api/chat", { cache: "no-store" })).json()) as {
          shared: ChatListItem[];
          chats: ChatListItem[];
          own: ChatListItem | null;
          direct: DirectListItem[];
        };
        const groups = [...(data.shared ?? []), ...(data.own ? [data.own] : data.chats ?? [])]
          .filter((c) => c.active)
          .map((c) => ({ target: c.target, name: c.name, sub: c.site ?? "Group", group: true }));
        const people = (data.direct ?? [])
          .filter((p) => p.active)
          .map((p) => ({ target: `dm:${p.userId}`, name: p.name, sub: p.role + (p.site ? ` · ${p.site}` : ""), group: false }));
        setTargets([...groups, ...people].filter((t) => t.target !== exclude));
      } catch {
        setError("Could not load your chats.");
      }
    })();
  }, [exclude]);

  const toggle = (t: string) => setPicked((p) => (p.includes(t) ? p.filter((x) => x !== t) : p.length >= 10 ? p : [...p, t]));
  const term = q.trim().toLowerCase();
  const shown = (targets ?? []).filter((t) => !term || `${t.name} ${t.sub}`.toLowerCase().includes(term));

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/chat/messages/${msg.id}/forward`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targets: picked }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return setError(data.error ?? "Could not forward.");
      onDone(data.forwarded ?? picked.length);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat-dialog-wrap" onClick={onClose}>
      <div className="chat-dialog forward-dialog" role="dialog" aria-modal="true" aria-label="Forward message" onClick={(e) => e.stopPropagation()}>
        <h3>Forward to…</h3>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" aria-label="Search chats" />
        <div className="forward-list">
          {!targets && !error && <div className="muted small">Loading…</div>}
          {targets && shown.length === 0 && <div className="muted small">No chats found.</div>}
          {shown.map((t) => (
            <label key={t.target} className={`forward-row${picked.includes(t.target) ? " on" : ""}`}>
              <input type="checkbox" checked={picked.includes(t.target)} onChange={() => toggle(t.target)} />
              <span className={`avatar sm${t.group ? " group" : ""}`}>{t.group ? "👥" : t.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}</span>
              <span className="forward-text">
                <b>{t.name}</b>
                <small>{t.sub}</small>
              </span>
            </label>
          ))}
        </div>
        {error && <div className="alert error">{error}</div>}
        <button type="button" className="btn" disabled={busy || picked.length === 0} onClick={send}>
          {busy ? "Forwarding…" : `Forward${picked.length ? ` (${picked.length})` : ""}`}
        </button>
        <button type="button" className="link-btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
