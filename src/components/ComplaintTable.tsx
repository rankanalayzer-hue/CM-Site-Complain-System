import Link from "next/link";
import type { Severity } from "@prisma/client";
import type { ComplaintWithRelations } from "@/lib/complaints";
import { categoryLabel, ROLE_LABELS, SEVERITY_LABELS } from "@/lib/constants";
import { poolRoles } from "@/lib/routing";
import { elapsedSeconds, formatDuration, formatKarachi } from "@/lib/time";

export type TableView = "OPEN" | "RESOLVED" | "ALL";

export function StatusBadge({ status, responded = false }: { status: string; responded?: boolean }) {
  const inProgress = status === "OPEN" && responded;
  return (
    <span className={`status ${inProgress ? "PROGRESS" : status}`}>
      {status !== "OPEN" ? "Resolved" : inProgress ? "In progress" : "Open"}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <span className={`sev-badge sev-${severity}`}>{SEVERITY_LABELS[severity]}</span>;
}

function holderOf(c: ComplaintWithRelations) {
  if (!c.routed || c.status !== "OPEN") return "—";
  if (c.assignedTo) return c.assignedTo.name;
  return poolRoles(c.category, c.stage)
    .map((r) => ROLE_LABELS[r])
    .join(" / ");
}

function dueText(c: ComplaintWithRelations, now: Date) {
  if (!c.deadlineAt) return c.routed && c.stage === "DIRECTOR" ? "Last step" : "—";
  const left = Math.round((c.deadlineAt.getTime() - now.getTime()) / 1000);
  return left > 0 ? formatDuration(left) : "Overdue";
}

export default function ComplaintTable({
  complaints,
  view,
  showSite = true,
  showHolder = false,
  now = new Date(),
}: {
  complaints: ComplaintWithRelations[];
  view: TableView;
  showSite?: boolean;
  /** Management: who has it now and how long until it moves up. */
  showHolder?: boolean;
  now?: Date;
}) {
  if (complaints.length === 0) {
    return <p className="muted">No complaints match this view.</p>;
  }
  const showResolution = view !== "OPEN";
  return (
    <div className="table-wrap">
      <table className="cards complaint-table" data-testid="complaint-table">
        <thead>
          <tr>
            <th>Reference</th>
            {showSite && <th>Site</th>}
            <th>Title</th>
            {view !== "RESOLVED" && <th>Category</th>}
            <th>Severity</th>
            {view === "ALL" && <th>Status</th>}
            {showHolder && view === "OPEN" && <th>With</th>}
            <th>Submitted by</th>
            <th>Submitted at</th>
            {view === "OPEN" && <th>Open for</th>}
            {showHolder && view === "OPEN" && <th>Moves up in</th>}
            {showResolution && <th>Resolved by</th>}
            {showResolution && <th>Resolved at</th>}
            {showResolution && <th>Response time</th>}
            {showResolution && <th>Time taken</th>}
          </tr>
        </thead>
        <tbody>
          {complaints.map((c) => {
            const due = dueText(c, now);
            return (
              <tr key={c.id} className={`sev-row-${c.severity ?? "NONE"}${c.status === "OPEN" ? "" : " is-resolved"}`}>
                <td className="nowrap card-title" data-label="Reference">
                  <Link href={`/complaints/${c.id}`}>{c.reference}</Link>
                </td>
                {showSite && (
                  <td data-label="Site">
                    <span className="site-chip">{c.site.name}</span>
                  </td>
                )}
                <td data-label="Title" className="title-cell">
                  <Link href={`/complaints/${c.id}`}>{c.title}</Link>
                </td>
                {view !== "RESOLVED" && <td data-label="Category">{categoryLabel(c.category, c.supplyType)}</td>}
                <td data-label="Severity">{c.severity ? <SeverityBadge severity={c.severity} /> : <span className="muted">—</span>}</td>
                {view === "ALL" && (
                  <td data-label="Status">
                    <StatusBadge status={c.status} responded={!!c.respondedAt} />
                  </td>
                )}
                {showHolder && view === "OPEN" && (
                  <td data-label="With">{holderOf(c) === "—" ? "—" : <span className="with-pill">{holderOf(c)}</span>}</td>
                )}
                <td data-label="Submitted by">{c.submittedBy.name}</td>
                <td className="nowrap" data-label="Submitted at">{formatKarachi(c.submittedAt)}</td>
                {view === "OPEN" && <td data-label="Open for">{formatDuration(elapsedSeconds(c.submittedAt, now))}</td>}
                {showHolder && view === "OPEN" && (
                  <td data-label="Moves up in" className={due === "Overdue" ? "overdue" : undefined}>
                    {due}
                  </td>
                )}
                {showResolution && <td data-label="Resolved by">{c.resolvedBy?.name ?? "—"}</td>}
                {showResolution && <td className="nowrap" data-label="Resolved at">{formatKarachi(c.resolvedAt)}</td>}
                {showResolution && (
                  <td data-label="Response time">{c.responseSeconds === null ? "—" : formatDuration(c.responseSeconds)}</td>
                )}
                {showResolution && <td data-label="Time taken">{formatDuration(c.resolutionSeconds)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
