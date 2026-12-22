"use client";

/** Browser-side helpers shared by the settings page, sign-in and sign-out. */
export type PushSupport =
  | { ok: true }
  | { ok: false; reason: "insecure" | "unsupported" | "ios-needs-home-screen" | "ios-too-old" };

export function isIos(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function pushSupport(): PushSupport {
  if (!window.isSecureContext) return { ok: false, reason: "insecure" };
  const hasApis = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (isIos()) {
    const m = navigator.userAgent.match(/OS (\d+)_(\d+)/);
    const ver = m ? Number(m[1]) + Number(m[2]) / 100 : 99;
    if (ver < 16.04) return { ok: false, reason: "ios-too-old" };
    if (!isStandalone()) return { ok: false, reason: "ios-needs-home-screen" };
  }
  return hasApis ? { ok: true } : { ok: false, reason: "unsupported" };
}

export async function currentSubscription(timeoutMs = 2000): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), timeoutMs));
  const lookup = navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription() ?? null);
  return Promise.race([lookup, timeout]).catch(() => null);
}

export function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function guessDeviceLabel(): string {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? "Android" : isIos() ? "iPhone/iPad" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Device";
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${os} · ${browser}${isStandalone() ? " (app)" : ""}`;
}

/**
 * After sign-in / on app load: make sure this browser's push registration belongs to the
 * signed-in user; if it belonged to someone else, the server drops it and we unsubscribe here.
 */
export async function reconcilePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  try {
    const res = await fetch("/api/push/reconcile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    });
    if (res.ok && (await res.json()).unsubscribeBrowser) await sub.unsubscribe();
  } catch {
    /* best effort */
  }
}

/**
 * Asks for permission, subscribes this browser with the server's key and registers the device.
 * Returns the subscription endpoint. Throws a readable error when something fails.
 */
export async function enablePushOnThisDevice(serverKey: string): Promise<string> {
  const perm = await Notification.requestPermission();
  if (perm !== "granted") {
    throw new Error(
      perm === "denied"
        ? "Notifications are blocked for this site. Allow them in the browser or phone settings (see the steps below), then try again."
        : "Permission was not granted. Tap Enable again and choose Allow.",
    );
  }
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const wanted = urlBase64ToUint8Array(serverKey);
  // A subscription made with a different server key cannot be used; replace it.
  if (sub && sub.options.applicationServerKey) {
    const have = new Uint8Array(sub.options.applicationServerKey);
    if (have.length !== wanted.length || have.some((b, i) => b !== wanted[i])) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted });
  const res = await fetch("/api/push/subscriptions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...sub.toJSON(), deviceLabel: guessDeviceLabel() }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Could not register this device.");
  return sub.endpoint;
}
