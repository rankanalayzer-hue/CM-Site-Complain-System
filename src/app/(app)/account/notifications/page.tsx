import { requireUser } from "@/lib/session";
import NotificationSetup from "./NotificationSetup";

export const dynamic = "force-dynamic";

export default async function PhoneAlertsPage() {
  await requireUser();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Phone notifications</h1>
          <p className="muted" style={{ margin: 0 }}>
            Get an alert on this phone or computer when a site submits a complaint, even when the app is closed.
          </p>
        </div>
      </div>
      <NotificationSetup />
      <div className="card">
        <h2>Setting up a phone</h2>
        <h3 style={{ fontSize: "1rem", marginBottom: 4 }}>Android (Chrome, Edge or Samsung Internet)</h3>
        <ol className="steps">
          <li>Open this app in Chrome and sign in.</li>
          <li>Optional but recommended: open the browser menu (⋮) and choose <b>Add to Home screen</b> or <b>Install app</b>.</li>
          <li>Open <b>Phone alerts</b> and tap <b>Enable phone notifications</b>, then tap <b>Allow</b>.</li>
          <li>Tap <b>Send test notification</b>, lock the phone and check the alert arrives.</li>
          <li>If alerts are blocked: Android Settings → Apps → Chrome → Notifications → allow, and in Chrome tap the lock icon by the address → Permissions → Notifications → Allow.</li>
        </ol>
        <h3 style={{ fontSize: "1rem", marginBottom: 4 }}>iPhone / iPad (iOS 16.4 or later)</h3>
        <ol className="steps">
          <li>Open this app in <b>Safari</b> and sign in.</li>
          <li>Tap the Share button (square with an arrow) and choose <b>Add to Home Screen</b>, then <b>Add</b>.</li>
          <li>Close Safari and open <b>Complaints</b> from the Home Screen icon. Sign in again if asked.</li>
          <li>Open <b>Phone alerts</b>, tap <b>Enable phone notifications</b> and choose <b>Allow</b>.</li>
          <li>Tap <b>Send test notification</b>. iPhones only allow web notifications for apps opened from the Home Screen.</li>
          <li>If alerts are blocked: iPhone Settings → Notifications → Complaints → Allow Notifications.</li>
        </ol>
        <p className="muted small" style={{ marginBottom: 0 }}>
          The alert only says “New site complaint”; details are shown after you open it and sign in. Signing out on a
          device stops its alerts. Closing the tab or app does not.
        </p>
      </div>
    </>
  );
}
