/**
 * Web Push configuration. VAPID keys come from the server environment only;
 * the private key is never sent to browsers.
 */
export function pushConfig() {
  const publicKey = process.env.VAPID_PUBLIC_KEY ?? "";
  const privateKey = process.env.VAPID_PRIVATE_KEY ?? "";
  const subject = process.env.VAPID_SUBJECT ?? "";
  return {
    enabled: Boolean(publicKey && privateKey && /^(mailto:|https:\/\/)/.test(subject)),
    publicKey,
    privateKey,
    subject,
  };
}

/**
 * Push services used by real browsers. The server only ever POSTs to these hosts,
 * so a malicious "subscription" cannot make it call internal or arbitrary URLs (SSRF).
 * PUSH_ENDPOINT_ALLOWLIST adds extra host[:port] entries (used only by isolated tests).
 */
const DEFAULT_PUSH_HOST_SUFFIXES = [
  "fcm.googleapis.com", // Chrome, Edge (Android/desktop), Samsung Internet
  "android.googleapis.com",
  "push.services.mozilla.com", // Firefox
  "push.apple.com", // Safari / iPhone Home Screen apps (web.push.apple.com)
  "notify.windows.com", // Edge on Windows (wns2-*.notify.windows.com)
];

export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const extra = (process.env.PUSH_ENDPOINT_ALLOWLIST ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (extra.includes(url.host.toLowerCase())) return true;
  const host = url.hostname.toLowerCase();
  return DEFAULT_PUSH_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

/** Generic lock-screen content: never includes the site, title or description. */
export const COMPLAINT_PUSH_TEXT = {
  title: "New complaint",
  body: "Open the Complaints app to view it.",
};

/** Generic lock-screen texts for the other complaint events (same rule: no details). */
export const PUSH_TEXTS = {
  assigned: { title: "Complaint assigned to you", body: "Open the Complaints app to view it." },
  escalated: { title: "Complaint escalated to you", body: "A complaint missed its time limit. Open the Complaints app." },
  resolved: { title: "Complaint resolved", body: "The site supervisor marked a complaint as resolved." },
};
