import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { categoryLabel, MANAGEMENT_ROLES, MANAGEMENT_TEAM_ROLES, ROLE_LABELS } from "@/lib/constants";
import { complaintsReceivedBy, personReport, reportRange } from "@/lib/reports";
import { formatDuration, formatKarachi } from "@/lib/time";
import { SeverityBadge, StatusBadge } from "@/components/ComplaintTable";

type SP = Promise<{ from?: string; to?: string; user?: string; site?: string }>;

const HOW: Record<string, string> = { ROUTED: "Sent", ASSIGNED: "Assigned", ESCALATED: "Escalated" };

/** How many complaints each person received, responded to, resolved or missed, in a date range. */
export default async function ReportsPage({ searchParams }: { searchParams: SP }) {
  await requireUser(MANAGEMENT_TEAM_ROLES);
  const sp = await searchParams;
  const range = reportRange(sp.from, sp.to);
  const userId = sp.user || "";
  const siteId = sp.site || "";

  const [people, sites] = await Promise.all([
    prisma.user.findMany({
      where: { role: { in: MANAGEMENT_ROLES } },
      orderBy: [{ role: "asc" }, { name: "asc" }],
      select: { id: true, name: true, role: true },
    }),
    prisma.site.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  const person = people.find((p) => p.id === userId);
  const [rows, list] = await Promise.all([
    personReport({ start: range.start, end: range.end, userId: person?.id, siteId }),
    person ? complaintsReceivedBy({ userId: person.id, start: range.start, end: range.end, siteId }) : null,
  ]);
  const total = (k: "received" | "responded" | "resolved" | "missed") => rows.reduce((s, r) => s + r[k], 0);
  const link = (id: string) => {
    const p = new URLSearchParams({ from: range.fromDay, to: range.toDay, user: id });
    if (siteId) p.set("site", siteId);
    return `/reports?${p}`;
  };

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">Reports</p>
          <h1>{person ? person.name : "Who handled what"}</h1>
          <div className="muted">
            {range.fromDay} to {range.toDay} · Pakistan time
          </div>
        </div>
      </div>

      <div className="card">
        <form className="filters" method="get" data-testid="report-filters">
          <div>
            <label htmlFor="from">From</label>
            <input id="from" name="from" type="date" defaultValue={range.fromDay} />
          </div>
          <div>
            <label htmlFor="to">To</label>
            <input id="to" name="to" type="date" defaultValue={range.toDay} />
          </div>
          <div>
            <label htmlFor="user">Person</label>
            <select id="user" name="user" defaultValue={userId}>
              <option value="">Everyone</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({ROLE_LABELS[p.role]})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="site">Site</label>
            <select id="site" name="site" defaultValue={siteId}>
              <option value="">All sites</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" type="submit">
              Show
            </button>
            <Link className="btn secondary" href="/reports">
              Reset
            </Link>
          </div>
        </form>
      </div>

      <div className="grid stats">
        <div className="stat tone-blue">
          <div className="n">{total("received")}</div>
          <div className="l">Received</div>
        </div>
        <div className="stat tone-amber">
          <div className="n">{total("responded")}</div>
          <div className="l">Responded</div>
        </div>
        <div className="stat tone-green">
          <div className="n">{total("resolved")}</div>
          <div className="l">Resolved</div>
        </div>
        <div className="stat tone-red">
          <div className="n">{total("missed")}</div>
          <div className="l">Time limit missed</div>
        </div>
      </div>

      <div className="card">
        <h2>By person</h2>
        <div className="table-wrap">
          <table className="cards" data-testid="report-table">
            <thead>
              <tr>
                <th>Person</th>
                <th>Received</th>
                <th>Responded</th>
                <th>Resolved</th>
                <th>Missed</th>
                <th>Avg response</th>
                <th>Avg resolve</th>
                <th>Action time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="card-title" data-label="Person">
                    <Link href={link(r.id)}>{r.name}</Link>{" "}
                    <span className="muted small">
                      {ROLE_LABELS[r.role]}
                      {r.isActive ? "" : " · deactivated"}
                    </span>
                  </td>
                  <td data-label="Received">{r.received}</td>
                  <td data-label="Responded">{r.responded}</td>
                  <td data-label="Resolved">{r.resolved}</td>
                  <td data-label="Missed" className={r.missed ? "overdue" : undefined}>
                    {r.missed}
                  </td>
                  <td data-label="Avg response">{r.avgResponseSeconds === null ? "—" : formatDuration(r.avgResponseSeconds)}</td>
                  <td data-label="Avg resolve">{r.avgResolveSeconds === null ? "—" : formatDuration(r.avgResolveSeconds)}</td>
                  <td data-label="Action time">
                    {r.actions ? `${formatDuration(r.actionSeconds)} (${r.actions})` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">
          Received counts complaints sent, assigned or escalated to the person. Missed counts complaints that moved
          up from them because the response or resolve time ran out. Older complaints from before this change are not
          counted.
        </p>
      </div>

      {person && list && (
        <div className="card">
          <h2>Complaints that reached {person.name}</h2>
          {list.length === 0 ? (
            <p className="muted">None in this period.</p>
          ) : (
            <div className="table-wrap">
              <table className="cards" data-testid="report-list">
                <thead>
                  <tr>
                    <th>Reference</th>
                    <th>Site</th>
                    <th>Title</th>
                    <th>Category</th>
                    <th>Severity</th>
                    <th>How</th>
                    <th>When</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((c) => (
                    <tr key={c.id}>
                      <td className="card-title nowrap" data-label="Reference">
                        <Link href={`/complaints/${c.id}`}>{c.reference}</Link>
                      </td>
                      <td data-label="Site">{c.site.name}</td>
                      <td data-label="Title">{c.title}</td>
                      <td data-label="Category">{categoryLabel(c.category, c.supplyType)}</td>
                      <td data-label="Severity">{c.severity ? <SeverityBadge severity={c.severity} /> : "—"}</td>
                      <td data-label="How">{HOW[c.how] ?? c.how}</td>
                      <td className="nowrap" data-label="When">{formatKarachi(c.at)}</td>
                      <td data-label="Status">
                        <StatusBadge status={c.status} responded={!!c.respondedById} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
