"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "@/components/ConfirmDialog";

export type Permissions = {
  respond: boolean;
  resolve: boolean;
  assign: boolean;
  chooseSeverity: boolean;
  startAction: boolean;
  stopAction: boolean;
  remark: boolean;
};

type Kind = "respond" | "resolve" | "start" | "stop" | "assign";

const TEXT: Record<Kind, { title: string; confirm: string; body: string }> = {
  respond: {
    title: "Respond to this complaint?",
    confirm: "Respond",
    body: "You take this complaint. Its resolve time starts now.",
  },
  resolve: {
    title: "Mark this complaint as Resolved?",
    confirm: "Confirm – mark Resolved",
    body: "Confirm only when the problem is really fixed at your site. The complaint is closed with you as the resolver and the current time, management is told, and this cannot be undone.",
  },
  start: { title: "Start an action?", confirm: "Start Action", body: "Action time counts until you click Stop Action. Only you can stop it." },
  stop: { title: "Stop the action?", confirm: "Stop Action", body: "The action time is saved." },
  assign: { title: "Assign this complaint", confirm: "Assign", body: "" },
};

/**
 * The buttons on a complaint: Respond, Resolve, Start/Stop Action and (Senior Manager) Assign.
 * Each asks for confirmation and, for management, takes an optional remark.
 */
export default function ComplaintActions({
  complaintId,
  reference,
  can,
  needsSeverity,
  assignees,
  selfId,
}: {
  complaintId: string;
  reference: string;
  can: Permissions;
  needsSeverity: boolean;
  assignees: { id: string; label: string }[];
  selfId: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<Kind | null>(null);
  const [busy, setBusy] = useState(false);
  const [remark, setRemark] = useState("");
  const [assignee, setAssignee] = useState("");
  const [severity, setSeverity] = useState("");
  const [msg, setMsg] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const cancel = useCallback(() => setOpen(null), []);

  const show = (k: Kind) => {
    setRemark("");
    setAssignee(can.assign ? "" : selfId);
    setSeverity("");
    setMsg(null);
    setOpen(k);
  };

  async function confirm() {
    if (!open || busy) return;
    if (open === "assign") {
      if (can.assign && !assignee) return setMsg({ kind: "error", text: "Choose who should handle it." });
      if (needsSeverity && !severity) return setMsg({ kind: "error", text: "Choose Critical, Major or Minor." });
    }
    setBusy(true);
    setMsg(null);
    const r = remark.trim() || undefined;
    const call: Record<Kind, [string, object]> = {
      respond: [`/api/complaints/${complaintId}/respond`, { remark: r }],
      resolve: [`/api/complaints/${complaintId}/resolve`, { remark: r }],
      start: [`/api/complaints/${complaintId}/action`, { op: "start", remark: r }],
      stop: [`/api/complaints/${complaintId}/action`, { op: "stop", remark: r }],
      assign: [`/api/complaints/${complaintId}/assign`, { assigneeId: assignee || selfId, severity: severity || undefined, remark: r }],
    };
    const [url, body] = call[open];
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
      if (data.alreadyResolved) {
        setMsg({ kind: "info", text: `Already resolved by ${data.complaint.resolvedBy?.name} at ${data.complaint.resolvedAtDisplay}.` });
      }
      setOpen(null);
      router.refresh();
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
      if (open !== "assign") setOpen(null);
    } finally {
      setBusy(false);
    }
  }

  const any = can.respond || can.resolve || can.assign || can.chooseSeverity || can.startAction || can.stopAction;
  if (!any && !msg) return null;
  const t = open ? TEXT[open] : null;

  return (
    <div className="complaint-actions">
      {msg && !open && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
      <div className="action-row">
        {(can.assign || can.chooseSeverity) && (
          <button className="btn secondary" onClick={() => show("assign")} data-testid="assign-btn">
            {can.assign ? "Assign" : "Choose severity"}
          </button>
        )}
        {can.respond && (
          <button className="btn" onClick={() => show("respond")} data-testid="respond-btn">
            Respond
          </button>
        )}
        {can.startAction && (
          <button className="btn secondary" onClick={() => show("start")} data-testid="start-action-btn">
            Start Action
          </button>
        )}
        {can.stopAction && (
          <button className="btn danger" onClick={() => show("stop")} data-testid="stop-action-btn">
            Stop Action
          </button>
        )}
        {can.resolve && (
          <button className="btn success" onClick={() => show("resolve")} data-testid="resolve-btn">
            Mark as Resolved
          </button>
        )}
      </div>
      {t && (
        <ConfirmDialog
          open
          title={open === "assign" && !can.assign ? "Choose the severity" : t.title}
          confirmLabel={open === "assign" && !can.assign ? "Save" : t.confirm}
          busy={busy}
          onConfirm={confirm}
          onCancel={cancel}
        >
          {open === "assign" ? (
            <>
              {can.assign && (
                <div className="field">
                  <label htmlFor="assignee">Assign to</label>
                  <select id="assignee" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                    <option value="" disabled>
                      Choose a person
                    </option>
                    <option value={selfId}>Myself</option>
                    {assignees.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                  <p className="muted small">They get the full response time from now.</p>
                </div>
              )}
              {needsSeverity && (
                <fieldset className="severity-pick">
                  <legend>Severity (required)</legend>
                  {[
                    ["CRITICAL", "Critical", "respond 20 min · resolve 30 min"],
                    ["MAJOR", "Major", "respond 60 min · resolve 4 h"],
                    ["MINOR", "Minor", "respond 90 min · resolve 24 h"],
                  ].map(([v, l, d]) => (
                    <label key={v} className={`sev-option sev-${v}`}>
                      <input type="radio" name="severity" value={v} checked={severity === v} onChange={() => setSeverity(v)} />
                      <b>{l}</b> <span className="muted small">{d}</span>
                    </label>
                  ))}
                </fieldset>
              )}
            </>
          ) : (
            <p>
              <strong>{reference}</strong>: {t.body}
            </p>
          )}
          {can.remark && (
            <div className="field">
              <label htmlFor="remark">Remark (optional)</label>
              <textarea id="remark" value={remark} onChange={(e) => setRemark(e.target.value)} maxLength={1000} rows={3} />
            </div>
          )}
          {msg && open && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
        </ConfirmDialog>
      )}
    </div>
  );
}
