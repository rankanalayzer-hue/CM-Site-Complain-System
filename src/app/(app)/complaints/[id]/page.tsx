import { notFound } from "next/navigation";
import { requireUser, homePathFor } from "@/lib/session";
import { prisma } from "@/lib/db";
import { complaintPermissions, complaintTimeline, getComplaintForUser } from "@/lib/complaints";
import { categoryLabel, isManagementTeam, isViewOnly, ROLE_LABELS, SEVERITY_LABELS } from "@/lib/constants";
import { poolRoles, STAGE_LABELS, TIME_LIMITS } from "@/lib/routing";
import { markComplaintNotificationsRead } from "@/lib/notifications";
import { elapsedSeconds, formatDuration, formatKarachi } from "@/lib/time";
import { SeverityBadge, StatusBadge } from "@/components/ComplaintTable";
import BackButton from "@/components/BackButton";
import Countdown from "@/components/Countdown";
import AutoRefresh from "@/components/AutoRefresh";
import ComplaintActions from "./ComplaintActions";

type Params = Promise<{ id: string }>;
type SP = Promise<{ created?: string }>;

const mins = (ms: number) => formatDuration(Math.round(ms / 1000));

const CATEGORY_ICONS: Record<string, string> = {
  INTERNET_ELECTRICITY: "🌐",
  GATEWAY_SOFTWARE: "💻",
  POWER_OUTAGE: "⚡",
  TESTING_EQUIPMENT: "🧪",
  PRINTER_TONER: "🖨️",
  SITE_INFRASTRUCTURE: "🏗️",
  SITE_SAFETY: "🦺",
  STICKERS: "🏷️",
  STOCK_SUPPLIES: "📦",
  OTHER: "📝",
  EQUIPMENT: "🖨️",
  WATER_SUPPLY: "🚰",
  ELECTRICITY: "⚡",
  CLEANLINESS: "🧹",
  SAFETY: "🦺",
  MAINTENANCE: "🔧",
};

const TIMELINE_ICONS: Record<string, string> = {
  ROUTED: "📨",
  ASSIGNED: "👉",
  ESCALATED: "⬆️",
  RESPONDED: "🙋",
  RESOLVED: "✅",
  ACTION_STARTED: "▶️",
  ACTION_STOPPED: "⏹️",
};

export default async function ComplaintPage({ params, searchParams }: { params: Params; searchParams: SP }) {
  const user = await requireUser();
  const { id } = await params;
  const { created } = await searchParams;

  // Scope is enforced inside getComplaintForUser; complaints the user may not see 404.
  const c = await getComplaintForUser(user, id);
  if (!c) notFound();

  await markComplaintNotificationsRead(user.id, c.id);
  const mgmt = isManagementTeam(user.role);
  const now = new Date();
  const timeline = mgmt || c.routed ? await complaintTimeline(c.id) : null;
  const can = complaintPermissions(user, c, timeline?.running?.startedById ?? null);
  const assignees = can.assign
    ? await prisma.user.findMany({
        where: { role: { in: ["ADMIN", "GM", "HR"] }, isActive: true, id: { not: user.id } },
        orderBy: [{ role: "asc" }, { name: "asc" }],
        select: { id: true, name: true, role: true },
      })
    : [];

  const open = c.status === "OPEN";
  const holder = c.assignedTo
    ? `${c.assignedTo.name} (${ROLE_LABELS[c.assignedTo.role]})`
    : poolRoles(c.category, c.stage)
        .map((r) => ROLE_LABELS[r])
        .join(" and ");
  const phase = c.respondedAt ? "Resolve" : "Respond";
  const liveAction = timeline?.running
    ? elapsedSeconds(new Date(timeline.running.startedAt), now)
    : 0;

  const tile = (ico: string, label: string, value: React.ReactNode, opts: { testid?: string; sub?: React.ReactNode; tone?: string } = {}) => (
    <div className={`cx-tile${opts.tone ? ` tone-${opts.tone}` : ""}`}>
      <span className="cx-ico" aria-hidden="true">
        {ico}
      </span>
      <div className="cx-tile-text">
        <small>{label}</small>
        <b data-testid={opts.testid}>{value}</b>
        {opts.sub && <span className="cx-sub">{opts.sub}</span>}
      </div>
    </div>
  );
  const statusText = !open ? "Resolved" : c.respondedAt ? "In progress" : "Open";

  return (
    <>
      {open && <AutoRefresh ms={20000} />}
      <div className={`cx-hero sev-${c.severity ?? "NONE"}${open ? "" : " is-resolved"}`}>
        <div className="cx-hero-top">
          <BackButton fallback={homePathFor(user)} />
          {((mgmt && !isViewOnly(user.role)) || can.resolve) && (
            <ComplaintActions
              complaintId={c.id}
              reference={c.reference}
              can={can}
              needsSeverity={!c.severity}
              selfId={user.id}
              assignees={assignees.map((a) => ({ id: a.id, label: `${a.name} (${ROLE_LABELS[a.role]})` }))}
            />
          )}
        </div>
        <div className="cx-hero-main">
          <span className="cx-cat-ico" aria-hidden="true">
            {CATEGORY_ICONS[c.category] ?? "🛠️"}
          </span>
          <div className="cx-hero-text">
            <div className="cx-ref">
              <span data-testid="reference">{c.reference}</span>
              <span className="cx-dot">•</span>
              {categoryLabel(c.category, c.supplyType)}
            </div>
            <h1>{c.title}</h1>
            <div className="cx-badges">
              <StatusBadge status={c.status} responded={!!c.respondedAt} />
              {c.severity && <SeverityBadge severity={c.severity} />}
              <span className="cx-chip">📍 {c.site.name}</span>
              <span className="cx-chip">🕒 {formatKarachi(c.submittedAt)}</span>
            </div>
          </div>
        </div>
      </div>

      {created && (
        <div className="alert success">
          Complaint submitted. Reference number <strong>{c.reference}</strong>. Management has been notified.
        </div>
      )}

      {open && c.routed && mgmt && (
        <div className={`holder-strip stage-${c.stage}`} data-testid="holder-strip">
          <div>
            <span className="hs-ico" aria-hidden="true">👤</span>
            <span className="small">With</span>
            <b>{holder}</b>
          </div>
          <div>
            <span className="hs-ico" aria-hidden="true">🪜</span>
            <span className="small">Step</span>
            <b>{STAGE_LABELS[c.stage]}</b>
          </div>
          <div>
            <span className="hs-ico" aria-hidden="true">⏱️</span>
            <span className="small">{c.severity ? `${phase} within` : "Severity"}</span>
            <b>
              {c.severity
                ? mins(c.respondedAt ? TIME_LIMITS[c.severity].resolveMs : TIME_LIMITS[c.severity].respondMs)
                : "Senior Manager must choose"}
            </b>
          </div>
          <div className="hs-count">
            <span className="hs-ico" aria-hidden="true">⏳</span>
            <span className="small">{c.deadlineAt ? "Moves up in" : "Next step"}</span>
            <b>
              {c.deadlineAt ? (
                <Countdown until={c.deadlineAt.toISOString()} serverNow={now.toISOString()} />
              ) : c.stage === "DIRECTOR" ? (
                "Last step"
              ) : (
                "Waiting for severity"
              )}
            </b>
          </div>
        </div>
      )}

      <div className="card cx-card">
        <h2>Details</h2>
        <div className="cx-grid">
          {tile(open ? (c.respondedAt ? "🔧" : "🟠") : "✅", "Status", statusText, { testid: "status", tone: open ? (c.respondedAt ? "blue" : "amber") : "green" })}
          {tile("🏢", "Site", <>{c.site.name} {c.site.area && <span className="muted">({c.site.area})</span>}</>, { sub: c.site.address })}
          {tile(CATEGORY_ICONS[c.category] ?? "🛠️", "Category", categoryLabel(c.category, c.supplyType))}
          {c.routed &&
            tile("🚨", "Severity", c.severity ? SEVERITY_LABELS[c.severity] : "Not chosen yet", {
              testid: "severity",
              tone: c.severity === "CRITICAL" ? "red" : c.severity === "MAJOR" ? "orange" : c.severity === "MINOR" ? "sky" : undefined,
            })}
          {tile("🧑‍💼", "Submitted by", c.submittedBy.name)}
          {tile("🗓️", "Submitted at", formatKarachi(c.submittedAt))}
          {c.respondedAt &&
            tile("🙋", "Responded by", <>{c.respondedBy?.name}{c.respondedBy && <span className="muted"> ({ROLE_LABELS[c.respondedBy.role]})</span>}</>)}
          {c.respondedAt &&
            tile("⚡", "Response time", formatDuration(c.responseSeconds), { testid: "response-time", sub: `at ${formatKarachi(c.respondedAt)}`, tone: "blue" })}
          {open && tile("⌛", "Open for", formatDuration(elapsedSeconds(c.submittedAt, now)), { tone: "amber" })}
          {open && c.respondedAt && tile("🔄", "Resolve time so far", formatDuration(elapsedSeconds(c.respondedAt, now)))}
          {!open &&
            tile("👍", "Resolved by", <>{c.resolvedBy?.name}{c.resolvedBy && <span className="muted"> ({ROLE_LABELS[c.resolvedBy.role]})</span>}</>, { testid: "resolved-by" })}
          {!open && tile("🏁", "Resolved at", formatKarachi(c.resolvedAt))}
          {!open && c.resolveSeconds !== null &&
            tile("🛠️", "Resolve time", formatDuration(c.resolveSeconds), { testid: "resolve-time", sub: "from Respond to Resolve", tone: "green" })}
          {!open &&
            tile("⏲️", "Time taken", formatDuration(c.resolutionSeconds), {
              testid: "time-taken",
              sub: `${c.resolutionSeconds} seconds from submission, includes nights/weekends/holidays`,
              tone: "green",
            })}
          {mgmt && timeline && (timeline.actionSeconds > 0 || timeline.running) &&
            tile("▶️", "Action time", formatDuration(timeline.actionSeconds + liveAction), {
              testid: "action-time",
              sub: timeline.running ? `running, started by ${timeline.running.startedBy}` : undefined,
              tone: "violet",
            })}
        </div>
      </div>

      <div className="card cx-card">
        <h2>Description</h2>
        <div className="description cx-desc">{c.description}</div>
      </div>

      {mgmt && timeline && timeline.entries.length > 0 && (
        <div className="card cx-card">
          <h2>History and remarks</h2>
          <ol className="timeline" data-testid="timeline">
            {timeline.entries.map((e) => (
              <li key={e.id} className={`tl-${e.kind}`}>
                <span className="tl-ico" aria-hidden="true">
                  {TIMELINE_ICONS[e.kind] ?? "•"}
                </span>
                <div className="tl-body">
                  <div className="tl-text">{e.text}</div>
                  {e.remark && <div className="tl-remark">“{e.remark}”</div>}
                  <div className="muted small">{e.atDisplay}</div>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}
