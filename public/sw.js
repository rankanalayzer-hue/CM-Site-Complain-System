/* Internal Complaint Management System service worker.
 *
 * Privacy rule: this worker NEVER caches pages, complaint data or API responses.
 * It only pre-caches a static offline page and icons, shows push notifications,
 * and opens the right complaint when a notification is tapped.
 */
const STATIC_CACHE = "scms-static-v1";
const STATIC_FILES = ["/offline.html", "/icons/icon-192.png", "/icons/badge-96.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((c) => c.addAll(STATIC_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Page navigations go to the network; only when offline is the static offline page shown.
// Nothing fetched here is ever stored.
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(fetch(event.request).catch(() => caches.match("/offline.html")));
});

function receipt(data, kind) {
  if (!data || !data.jobId || !data.receiptToken) return Promise.resolve();
  return fetch("/api/push/receipt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId: data.jobId, token: data.receiptToken, event: kind }),
    credentials: "omit",
  }).catch(() => {});
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = {};
  }
  // Generic text only; details are shown after the user opens the app and signs in.
  const title = data.title || "New site complaint";
  const options = {
    body: data.body || "Open the Complaints app to view it.",
    tag: data.tag || "scms",
    renotify: true, // a retry for the same complaint replaces the old notification but still alerts
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    data: { url: data.url || "/", jobId: data.jobId, receiptToken: data.receiptToken },
  };
  event.waitUntil(Promise.all([self.registration.showNotification(title, options), receipt(data, "received")]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  // Only ever open pages on this site.
  const target = new URL(data.url || "/", self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    Promise.all([
      receipt(data, "clicked"),
      self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
        for (const w of wins) {
          if (new URL(w.url).origin === self.location.origin && "focus" in w) {
            return w.focus().then((f) => (f && "navigate" in f ? f.navigate(target.href) : null));
          }
        }
        // Not signed in? The page redirects to /login?next=... and returns here after sign-in.
        return self.clients.openWindow(target.href);
      }),
    ]),
  );
});

// The push service rotated this device's subscription: re-register it (needs a signed-in session cookie).
self.addEventListener("pushsubscriptionchange", (event) => {
  const old = event.oldSubscription;
  const options = old && old.options ? old.options : null;
  if (!options) return;
  event.waitUntil(
    self.registration.pushManager.subscribe(options).then((sub) =>
      fetch("/api/push/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ ...sub.toJSON(), deviceLabel: "Renewed device" }),
      }),
    ).catch(() => {}),
  );
});
