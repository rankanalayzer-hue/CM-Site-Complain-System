import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { MANAGEMENT_ROLES, MANAGEMENT_TEAM_ROLES } from "@/lib/constants";
import { averageResolutionSeconds, complaintCounts, listComplaints, normalizePageSize } from "@/lib/complaints";
import { formatDuration } from "@/lib/time";
import ComplaintTable from "@/components/ComplaintTable";
import Pagination from "@/components/Pagination";
import { Icon } from "@/components/Sidebar";

type SP = Promise<{ site?: string; q?: string; page?: string; pageSize?: string }>;

/** History of resolved complaints across all sites, with the time each one took to resolve. */
export default async function HistoryPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser(MANAGEMENT_TEAM_ROLES);
  const sp = await searchParams;
  const siteId = sp.site || "";
  const q = sp.q ?? "";
  const pageSize = normalizePageSize(sp.pageSize);

  const [sites, counts, avg, result] = await Promise.all([
    prisma.site.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    complaintCounts(user, siteId),
    averageResolutionSeconds(user, siteId),
    listComplaints(user, { status: "RESOLVED", siteId, q, page: sp.page, pageSize }),
  ]);
  const selected = sites.find((s) => s.id === siteId);

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">Previous complaints</p>
          <h1>Resolution history</h1>
          <div className="muted">{selected ? selected.name : "All sites"} · newest resolved first · times in PKT</div>
        </div>
      </div>

      <div className="grid stats">
        <div className="stat tone-green">
          <span className="stat-ico"><Icon name="history" /></span>
          <div className="n">{counts.resolved}</div>
          <div className="l">Complaints resolved</div>
        </div>
        <div className="stat tone-blue">
          <span className="stat-ico"><Icon name="pulse" /></span>
          <div className="n n-text">{avg === null ? "—" : formatDuration(avg)}</div>
          <div className="l">Average time to resolve</div>
        </div>
        <div className="stat tone-amber">
          <span className="stat-ico"><Icon name="inbox" /></span>
          <div className="n">{counts.open}</div>
          <div className="l">Still open</div>
        </div>
      </div>

      <div className="card">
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
            <label htmlFor="q">Search</label>
            <input id="q" name="q" defaultValue={q} placeholder="Reference, title or description" />
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" type="submit">
              Apply
            </button>
            <Link className="btn secondary" href="/history">
              Reset
            </Link>
          </div>
        </form>
        <ComplaintTable complaints={result.items} view="RESOLVED" />
        <Pagination
          basePath="/history"
          params={{ site: siteId || undefined, q: q || undefined }}
          page={result.page}
          pageSize={result.pageSize}
          total={result.total}
          totalPages={result.totalPages}
        />
      </div>
    </>
  );
}
