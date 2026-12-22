"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { currentSubscription, enablePushOnThisDevice, pushSupport, type PushSupport } from "@/lib/push/client";

type Device = {
  id: string;
  deviceLabel: string;
  endpointHost: string;
  createdAtDisplay: string;
  lastSuccessDisplay: string | null;
  endpoint: string;
};
type JobStatus = {
  status: string;
  attempts: number;
  lastError: string | null;
  acceptedAt: string | null;
  deviceReceivedAt: string | null;
};

const UNSUPPORTED_TEXT: Record<Exclude<PushSupport, { ok: true }>["reason"], string> = {
  insecure: "Notifications need a secure (https://) address. Open the app using its https link.",
  unsupported:
    "This browser cannot receive web notifications. On Android use Chrome, Edge or Samsung Internet; on iPhone add the app to the Home Screen first.",
  "ios-needs-home-screen":
    "On iPhone, add this app to the Home Screen first (Safari → Share → Add to Home Screen), then open it from the Home Screen icon and come back to this page.",
  "ios-too-old": "This iPhone needs iOS 16.4 or later for web notifications. Update iOS in Settings → General → Software Update.",
};

export default function NotificationSetup() {
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | "n/a">("n/a");
  const [serverKey, setServerKey] = useState<string | null | undefined>(undefined);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "error" | "success" | "info"; text: string } | null>(null);
  const [job, setJob] = useState<JobStatus | null>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadDevices = useCallback(async () => {
    const res = await fetch("/api/push/subscriptions", { cache: "no-store" });
    if (res.ok) setDevices((await res.json()).devices);
  }, []);

  const refresh = useCallback(async () => {
    const s = pushSupport();
    setSupport(s);
    setPermission("Notification" in window ? Notification.permission : "n/a");
    const cfg = await fetch("/api/push/config", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
    setServerKey(cfg?.enabled ? cfg.publicKey : null);
    const sub = await currentSubscription();
    setEndpoint(sub?.endpoint ?? null);
    await loadDevices();
  }, [loadDevices]);

  useEffect(() => {
    refresh();
    return () => {
      if (poll.current) clearInterval(poll.current);
    };
  }, [refresh]);

  const thisDevice = endpoint ? devices.find((d) => d.endpoint === endpoint) : undefined;

  async function enable() {
    if (!serverKey) return;
    setBusy(true);
    setMsg(null);
    try {
      const endpoint = await enablePushOnThisDevice(serverKey);
      setEndpoint(endpoint);
      await loadDevices();
      setMsg({ kind: "success", text: "Phone notifications are on for this device. Send a test to check." });
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    } finally {
      if ("Notification" in window) setPermission(Notification.permission);
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    setMsg(null);
    try {
      const sub = await currentSubscription();
      if (sub) {
        await fetch("/api/push/subscriptions", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setEndpoint(null);
      setJob(null);
      await loadDevices();
      setMsg({ kind: "info", text: "Phone notifications are off for this device." });
    } finally {
      setBusy(false);
    }
  }

  async function removeOther(id: string) {
    setBusy(true);
    await fetch("/api/push/subscriptions", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    await loadDevices();
    setBusy(false);
  }

  async function sendTest() {
    if (!endpoint) return;
    setBusy(true);
    setMsg(null);
    setJob(null);
    try {
      const res = await fetch("/api/push/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not queue a test notification.");
      const id = data.jobId as string;
      setJob({ status: "QUEUED", attempts: 0, lastError: null, acceptedAt: null, deviceReceivedAt: null });
      if (poll.current) clearInterval(poll.current);
      const started = Date.now();
      poll.current = setInterval(async () => {
        const r = await fetch(`/api/push/jobs/${id}`, { cache: "no-store" });
        if (!r.ok) return;
        const j = (await r.json()).job as JobStatus;
        setJob(j);
        const done = j.deviceReceivedAt || ["FAILED", "EXPIRED", "SKIPPED"].includes(j.status);
        if (done || Date.now() - started > 120_000) {
          clearInterval(poll.current!);
          poll.current = null;
          if (j.status === "EXPIRED") refresh();
        }
      }, 1500);
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  if (!support || serverKey === undefined) {
    return (
      <div className="card">
        <p className="muted" style={{ margin: 0 }}>Checking this device…</p>
      </div>
    );
  }

  return (
    <>
      <div className="card" data-testid="push-setup">
        <h2>This device</h2>
        {msg && (
          <div className={`alert ${msg.kind}`} role={msg.kind === "error" ? "alert" : "status"}>
            {msg.text}
          </div>
        )}
        {serverKey === null ? (
          <div className="alert info" data-testid="push-not-configured">
            Phone notifications are not configured on the server yet. Ask the system administrator to set the VAPID keys.
          </div>
        ) : !support.ok ? (
          <div className="alert info" data-testid="push-unsupported">
            {UNSUPPORTED_TEXT[support.reason]}
          </div>
        ) : permission === "denied" && !thisDevice ? (
          <div className="alert error" data-testid="push-denied">
            Notifications are blocked for this site on this device. Allow them in the browser or phone settings (steps
            below), then reload this page.
          </div>
        ) : null}

        <p style={{ marginTop: 0 }}>
          Status:{" "}
          <b data-testid="push-state">
            {thisDevice ? `On (${thisDevice.deviceLabel})` : endpoint ? "Registered in browser, not on server" : "Off"}
          </b>
        </p>

        <div className="btn-row">
          {!thisDevice && (
            <button
              className="btn"
              onClick={enable}
              disabled={busy || !support.ok || serverKey === null}
              data-testid="push-enable"
            >
              Enable phone notifications
            </button>
          )}
          {thisDevice && (
            <>
              <button className="btn" onClick={sendTest} disabled={busy} data-testid="push-test">
                Send test notification
              </button>
              <button className="btn danger" onClick={disable} disabled={busy} data-testid="push-disable">
                Turn off on this device
              </button>
            </>
          )}
        </div>

        {job && (
          <div className="alert info" style={{ marginTop: 14, marginBottom: 0 }} data-testid="push-test-status">
            Test notification: <span className={`pill ${job.status}`}>{job.status.toLowerCase()}</span>
            {job.status === "ACCEPTED" && !job.deviceReceivedAt && " — handed to the push service, waiting for the device…"}
            {job.deviceReceivedAt && <b> — received by this device ✓</b>}
            {job.status === "RETRYING" && ` — will retry (attempt ${job.attempts})`}
            {job.lastError && ["FAILED", "EXPIRED", "RETRYING"].includes(job.status) && (
              <div className="small">{job.lastError}</div>
            )}
          </div>
        )}
      </div>

      <div className="card">
        <h2>Your registered devices ({devices.length})</h2>
        {devices.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No devices yet.</p>
        ) : (
          <ul className="device-list" data-testid="device-list">
            {devices.map((d) => (
              <li key={d.id}>
                <div>
                  <b>{d.deviceLabel}</b> {d.endpoint === endpoint && <span className="pill">this device</span>}
                  <div className="muted small">
                    Added {d.createdAtDisplay}
                    {d.lastSuccessDisplay ? ` · last delivered ${d.lastSuccessDisplay}` : ""}
                  </div>
                </div>
                {d.endpoint !== endpoint && (
                  <button className="btn small danger" disabled={busy} onClick={() => removeOther(d.id)}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
