import { requireUser } from "@/lib/session";
import { pushDiagnostics } from "@/lib/push/status";
import { ROLE_LABELS } from "@/lib/constants";
import AutoRefresh from "@/components/AutoRefresh";

export const dynamic = "force-dynamic";

const STATUS_HELP: Record<string, string> = {
  QUEUED: "saved, waiting for the worker",
  SENDING: "being sent now",
  RETRYING: "push service error, will retry",
  ACCEPTED: "accepted by Google / Apple / Mozilla push service",
  FAILED: "gave up after retries or a permanent error",
  EXPIRED: "device subscription gone (removed)",
  SKIPPED: "recipient no longer eligible",
};

export default async function PushStatusPage() {
  await requireUser(["ADMIN"]);
  const d = await pushDiagnostics();
  return (
    <>
      <AutoRefresh ms={15000} />
      <div className="page-head">
        <div>
          <h1>Push delivery status</h1>
          <p className="muted" style={{ margin: 0 }}>
            “Accepted” means the push service took the message. “Device received” is reported by the phone itself when
            the notification arrives (requires the phone to be online).
          </p>
        </div>
      </div>

      <div className="grid stats">
        <div className="stat">
          <div className="n" data-testid="push-configured">{d.configured ? "Yes" : "No"}</div>
          <div className="l">VAPID keys configured</div>
        </div>
        <div className="stat">
          <div className="n" data-testid="worker-health" style={{ color: d.worker.healthy ? "var(--ok)" : "var(--danger)" }}>
            {d.worker.healthy ? "Running" : "Not running"}
          </div>
          <div className="l">
            Delivery worker
            {d.worker.lastSeenSecondsAgo !== null ? ` · seen ${d.worker.lastSeenSecondsAgo}s ago` : " · never seen"}
          </div>
        </div>
        <div className="stat">
          <div className="n">{d.devices.length}</div>
          <div className="l">Registered devices</div>
        </div>
      </div>

      <div className="card">
        <h2>Jobs by status</h2>
        <div className="table-wrap">
          <table className="cards" data-testid="push-counts">
            <thead>
              <tr>
                <th>Status</th>
                <th>Meaning</th>
                <th>Last 24 h</th>
                <th>All time (90 days kept)</th>
              </tr>
            </thead>
            <tbody>
              {d.counts.map((c) => (
                <tr key={c.status}>
                  <td className="card-title" data-label="Status">
                    <span className={`pill ${c.status}`}>{c.status.toLowerCase()}</span>
                  </td>
                  <td data-label="Meaning" className="muted">{STATUS_HELP[c.status]}</td>
                  <td data-label="Last 24 h">{c.last24h}</td>
                  <td data-label="All time">{c.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h2>Recent jobs ({d.jobs.length})</h2>
        {d.jobs.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No push jobs yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="cards" data-testid="push-jobs">
              <thead>
                <tr>
                  <th>Created</th>
                  <th>Type</th>
                  <th>Recipient</th>
                  <th>Device</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>Accepted</th>
                  <th>Device received</th>
                  <th>Opened</th>
                  <th>Last error</th>
                </tr>
              </thead>
              <tbody>
                {d.jobs.map((j) => (
                  <tr key={j.id}>
                    <td className="nowrap card-title" data-label="Created">{j.createdAt}</td>
                    <td data-label="Type">{j.kind === "TEST" ? "Test" : (j.reference ?? "Complaint")}</td>
                    <td data-label="Recipient">
                      {j.recipient} <span className="muted small">{ROLE_LABELS[j.role]}</span>
                    </td>
                    <td data-label="Device">{j.device}</td>
                    <td data-label="Status">
                      <span className={`pill ${j.status}`}>{j.status.toLowerCase()}</span>
                      {j.nextAttemptAt && <div className="muted small">next {j.nextAttemptAt}</div>}
                    </td>
                    <td data-label="Attempts">{j.attempts}</td>
                    <td className="nowrap" data-label="Accepted">{j.acceptedAt ?? "—"}</td>
                    <td className="nowrap" data-label="Device received">{j.deviceReceivedAt ?? "—"}</td>
                    <td className="nowrap" data-label="Opened">{j.clickedAt ?? "—"}</td>
                    <td data-label="Last error" className="small">
                      {j.lastStatusCode ? `${j.lastStatusCode} ` : ""}
                      {j.lastError ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Registered devices</h2>
        {d.devices.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No devices registered.</p>
        ) : (
          <div className="table-wrap">
            <table className="cards" data-testid="push-devices">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Device</th>
                  <th>Push service</th>
                  <th>Added</th>
                  <th>Last delivered</th>
                  <th>Failures in a row</th>
                </tr>
              </thead>
              <tbody>
                {d.devices.map((v) => (
                  <tr key={v.id}>
                    <td className="card-title" data-label="User">
                      {v.user} <span className="muted small">{ROLE_LABELS[v.role]}</span>
                      {!v.userActive && <span className="inactive"> (deactivated)</span>}
                    </td>
                    <td data-label="Device">{v.deviceLabel}</td>
                    <td data-label="Push service">{v.pushService}</td>
                    <td className="nowrap" data-label="Added">{v.createdAt}</td>
                    <td className="nowrap" data-label="Last delivered">{v.lastSuccess ?? "—"}</td>
                    <td data-label="Failures in a row">{v.consecutiveFailures}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {d.worker.instances.length > 0 && (
        <div className="card">
          <h2>Worker instances</h2>
          <ul className="device-list">
            {d.worker.instances.map((w) => (
              <li key={w.id}>
                <div>
                  <b>{w.host}</b>
                  <div className="muted small">
                    started {w.startedAt} · last seen {w.lastSeen} · {w.processed} jobs processed
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
