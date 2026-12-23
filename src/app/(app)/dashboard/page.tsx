import Link from "next/link";
import { listSites } from "@/lib/sites";
import { requireUser } from "@/lib/session";
import { MANAGEMENT_ROLES, MANAGEMENT_TEAM_ROLES } from "@/lib/constants";
import { complaintCounts, listComplaints, normalizePageSize, normalizeStatus, openCountsBySite, withMeCount } from "@/lib/complaints";
import ComplaintTable from "@/components/ComplaintTable";
import Pagination from "@/components/Pagination";
import AutoRefresh from "@/components/AutoRefresh";
import { Icon } from "@/components/Sidebar";

type SP = Promise<{ status?: string; site?: string; q?: string; page?: string; pageSize?: string }>;

export default async function ManagementDashboard({ searchParams }: { searchParams: SP }) {
  const user = await requireUser(MANAGEMENT_TEAM_ROLES);
  const sp = await searchParams;
  const rawStatus = (sp.status ?? "open").toLowerCase();
  // "withme": open complaints this user (or their role's group) holds right now.
  const withMe = rawStatus === "withme";
  const status = rawStatus === "all" ? undefined : withMe ? "OPEN" : (normalizeStatus(rawStatus) ?? "OPEN");
  const view = status ?? "ALL";
  const siteId = sp.site || "";
  const q = sp.q ?? "";
  const pageSize = normalizePageSize(sp.pageSize);

  const [sites, counts, bySite, result, mineNow] = await Promise.all([
    listSites(),
    complaintCounts(user, siteId),
    openCountsBySite(user),
    listComplaints(user, { status, siteId, q, page: sp.page, pageSize, withMe }),
    withMeCount(user),
  ]);
  const selectedSite = sites.find((s) => s.id === siteId);

  const href = (s: string) => {
    const p = new URLSearchParams({ status: s });
    if (siteId) p.set("site", siteId);
    if (q) p.set("q", q);
    if (pageSize !== 25) p.set("pageSize", String(pageSize));
    return `/dashboard?${p}`;
  };

  return (
    <>
      <AutoRefresh />
      <div className="page-head">
        <div>
          <p className="eyebrow">Dashboard</p>
          <h1>{selectedSite ? selectedSite.name : "Management dashboard"}</h1>
          <div className="muted">{selectedSite ? selectedSite.area && `${selectedSite.area} · ` : "All sites you can see · "}times shown in PKT</div>
        </div>
        {selectedSite && (
          <Link className="btn secondary small" href="/dashboard">
            Show all sites
          </Link>
        )}
      </div>

      <div className="grid stats">
        <Link href={href("withme")} className="stat tone-red stat-link" data-testid="with-me">
          <span className="stat-ico"><Icon name="bell" /></span>
          <div className="n">{mineNow}</div>
          <div className="l">With you now</div>
        </Link>
        <div className="stat tone-amber">
          <span className="stat-ico"><Icon name="inbox" /></span>
          <div className="n">{counts.open}</div>
          <div className="l">Open</div>
        </div>
        <div className="stat tone-green">
          <span className="stat-ico"><Icon name="history" /></span>
          <div className="n">{counts.resolved}</div>
          <div className="l">Resolved</div>
        </div>
        <div className="stat tone-blue">
          <span className="stat-ico"><Icon name="list" /></span>
          <div className="n">{counts.open + counts.resolved}</div>
          <div className="l">Total</div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Open complaints by site</h2>
          <Link href="/history" className="btn secondary small">
            Previous complaints
          </Link>
        </div>
        {sites.length === 0 && <p className="muted">Sites appear here once their supervisor accounts are created.</p>}
        <div className="grid sites">
          {sites.map((s) => (
            <Link
              key={s.id}
              className={`site-chip${s.id === siteId ? " active" : ""}${(bySite.get(s.id) ?? 0) > 0 ? " has-open" : ""}`}
              href={`/dashboard?status=open&site=${s.id}`}
            >
              <span className="n">{bySite.get(s.id) ?? 0}</span>
              <span className="site-name">{s.name}</span>
              {s.area && <div className="muted small">{s.area}</div>}
            </Link>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="tabs">
          <Link href={href("withme")} className={withMe ? "active" : undefined}>
            With you ({mineNow})
          </Link>
          <Link href={href("open")} className={view === "OPEN" && !withMe ? "active" : undefined}>
            Open
          </Link>
          <Link href={href("resolved")} className={view === "RESOLVED" ? "active" : undefined}>
            Resolved
          </Link>
          <Link href={href("all")} className={view === "ALL" ? "active" : undefined}>
            All
          </Link>
        </div>
        <form className="filters" style={{ marginBottom: 14 }} method="get">
          <input type="hidden" name="pageSize" value={pageSize} />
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
          <div>
            <label htmlFor="status">Status</label>
            <select id="status" name="status" defaultValue={rawStatus === "all" ? "all" : withMe ? "withme" : view.toLowerCase()}>
              <option value="withme">With you</option>
              <option value="open">Open</option>
              <option value="resolved">Resolved</option>
              <option value="all">All</option>
            </select>
          </div>
          <div>
            <label htmlFor="q">Search</label>
            <input id="q" name="q" defaultValue={q} placeholder="Reference, title or description" />
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" type="submit">
              Apply
            </button>
            <Link className="btn secondary" href="/dashboard">
              Reset
            </Link>
          </div>
        </form>
        <ComplaintTable complaints={result.items} view={view} showHolder />
        <Pagination
          basePath="/dashboard"
          params={{ status: rawStatus === "all" ? "all" : withMe ? "withme" : view.toLowerCase(), site: siteId || undefined, q: q || undefined }}
          page={result.page}
          pageSize={result.pageSize}
          total={result.total}
          totalPages={result.totalPages}
        />
      </div>
    </>
  );
}
