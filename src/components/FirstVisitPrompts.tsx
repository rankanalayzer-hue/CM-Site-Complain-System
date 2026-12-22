"use client";

import { useEffect, useRef, useState } from "react";
import { enablePushOnThisDevice, isIos, isStandalone, pushSupport } from "@/lib/push/client";

const INSTALL_KEY = "icms:prompt:install";
const NOTIFY_KEY = "icms:prompt:notify";

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
type Step = "install" | "notify" | null;

const seen = (k: string) => {
  try {
    return localStorage.getItem(k) === "done";
  } catch {
    return true;
  }
};
const markSeen = (k: string) => {
  try {
    localStorage.setItem(k, "done");
  } catch {
    /* private mode: just don't remember */
  }
};

/**
 * The first time someone opens the system on a device: first "Add to Home Screen", then
 * "Enable notifications" (so alerts arrive while the app is closed). Each is shown once per
 * device; both can be done later from Phone alerts.
 */
export default function FirstVisitPrompts() {
  const [step, setStep] = useState<Step>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const installEvent = useRef<InstallEvent | null>(null);
  const [canInstall, setCanInstall] = useState(false);
  const serverKey = useRef<string | null>(null);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      installEvent.current = e as InstallEvent;
      setCanInstall(true);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  const nextAfterInstall = async () => {
    if (seen(NOTIFY_KEY) || !("Notification" in window) || Notification.permission !== "default") return setStep(null);
    if (!pushSupport().ok) return setStep(null);
    try {
      const cfg = await fetch("/api/push/config", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null));
      if (!cfg?.enabled || !cfg.publicKey) return setStep(null);
      serverKey.current = cfg.publicKey;
      setStep("notify");
    } catch {
      setStep(null);
    }
  };

  useEffect(() => {
    // Let the page settle first.
    const t = setTimeout(() => {
      if (!seen(INSTALL_KEY) && !isStandalone()) setStep("install");
      else {
        markSeen(INSTALL_KEY);
        void nextAfterInstall();
      }
    }, 1200);
    return () => clearTimeout(t);
  }, []);

  const finishInstall = () => {
    markSeen(INSTALL_KEY);
    setError(null);
    void nextAfterInstall();
  };

  async function install() {
    const e = installEvent.current;
    if (!e) return finishInstall();
    setBusy(true);
    try {
      await e.prompt();
      await e.userChoice;
    } finally {
      installEvent.current = null;
      setBusy(false);
      finishInstall();
    }
  }

  async function enable() {
    if (!serverKey.current) return;
    setBusy(true);
    setError(null);
    try {
      await enablePushOnThisDevice(serverKey.current);
      markSeen(NOTIFY_KEY);
      setStep(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!step) return null;
  const ios = isIos();
  return (
    <div className="modal-backdrop" data-testid={`prompt-${step}`}>
      <div className="modal first-visit" role="dialog" aria-modal="true" aria-labelledby="fv-title">
        <img src="/icons/icon-192.png" alt="" width={64} height={64} className="fv-icon" />
        {step === "install" ? (
          <>
            <h2 id="fv-title">Add to Home Screen</h2>
            <p>Open the complaint system like an app, straight from your home screen.</p>
            {!canInstall &&
              (ios ? (
                <ol className="fv-steps">
                  <li>
                    Tap the <b>Share</b> button <span aria-hidden="true">⬆</span> in Safari.
                  </li>
                  <li>
                    Choose <b>Add to Home Screen</b>, then <b>Add</b>.
                  </li>
                  <li>Open the app from the new icon. Notifications on iPhone work only from there.</li>
                </ol>
              ) : (
                <ol className="fv-steps">
                  <li>
                    Open the browser menu <span aria-hidden="true">⋮</span>.
                  </li>
                  <li>
                    Choose <b>Install app</b> or <b>Add to Home screen</b>.
                  </li>
                </ol>
              ))}
            <div className="modal-actions">
              <button className="btn secondary" onClick={finishInstall} disabled={busy}>
                {canInstall ? "Not now" : "OK"}
              </button>
              {canInstall && (
                <button className="btn" onClick={install} disabled={busy} data-testid="install-btn">
                  Add to Home Screen
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <h2 id="fv-title">Enable notifications</h2>
            <p>Get an alert on this device when a complaint needs you, even when the system is closed.</p>
            {error && <div className="alert error">{error}</div>}
            <div className="modal-actions">
              <button
                className="btn secondary"
                onClick={() => {
                  markSeen(NOTIFY_KEY);
                  setStep(null);
                }}
                disabled={busy}
              >
                Not now
              </button>
              <button className="btn" onClick={enable} disabled={busy} data-testid="notify-enable-btn">
                {busy ? "Enabling…" : "Enable notifications"}
              </button>
            </div>
            <p className="muted small">You can change this any time under Phone alerts.</p>
          </>
        )}
      </div>
    </div>
  );
}
