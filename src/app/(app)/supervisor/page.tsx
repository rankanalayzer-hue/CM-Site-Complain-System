import Link from "next/link";
import { requireUser } from "@/lib/session";
import { complaintCounts, listComplaints, normalizePageSize } from "@/lib/complaints";
import ComplaintTable from "@/components/ComplaintTable";
import Pagination from "@/components/Pagination";
import AutoRefresh from "@/components/AutoRefresh";
import { Icon } from "@/components/Sidebar";

type SP = Promise<{ q?: string; page?: string; pageSize?: string }>;

/** Supervisor dashboard: the site's requested complaints that are still waiting for management. */
export default async function SupervisorDashboard({ searchParams }: { searchParams: SP }) {
  const user = await requireUser(["SITE_SUPERVISOR"]);
  const sp = await searchParams;
  const q = sp.q ?? "";
  const pageSize = normalizePageSize(sp.pageSize);

  if (!user.site) {
    return (
      <div className="alert error">
        Your account is not assigned to a site yet. Please ask an Admin to assign your site.
      </div>
    );
  }

  const [counts, mine, result] = await Promise.all([
    complaintCounts(user),
    complaintCounts(user, null, { mine: true }),
    listComplaints(user, { status: "OPEN", q, page: sp.page, pageSize }),
  ]);

  return (
    <>
      <AutoRefresh />
      <div className="page-head">
        <div>
          <p className="eyebrow">Dashboard</p>
          <h1>Welcome, {user.name}</h1>
          <div className="muted">
            {user.site.name} · {user.site.address}
          </div>
        </div>
        <Link className="btn" href="/supervisor/new">
          + Request complaint
        </Link>
      </div>

      <div className="grid stats">
        <div className="stat tone-amber">
          <span className="stat-ico"><Icon name="inbox" /></span>
          <div className="n">{counts.open}</div>
          <div className="l">Requested · awaiting action</div>
        </div>
        <div className="stat tone-green">
          <span className="stat-ico"><Icon name="history" /></span>
          <div className="n">{counts.resolved}</div>
          <div className="l">Resolved at this site</div>
        </div>
        <div className="stat tone-blue">
          <span className="stat-ico"><Icon name="list" /></span>
          <div className="n">{mine.open + mine.resolved}</div>
          <div className="l">Submitted by you</div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h2>Requested complaints</h2>
            <div className="muted small">Submitted and not yet resolved by management.</div>
          </div>
          <Link href="/supervisor/complaints" className="btn secondary small">
            View all my complaints
          </Link>
        </div>
        <form className="filters" style={{ marginBottom: 14 }}>
          <input type="hidden" name="pageSize" value={pageSize} />
          <div>
            <label htmlFor="q">Search</label>
            <input id="q" name="q" defaultValue={q} placeholder="Reference, title or description" />
          </div>
          <div>
            <button className="btn secondary" type="submit">
              Search
            </button>
          </div>
        </form>
        <ComplaintTable complaints={result.items} view="OPEN" showSite={false} />
        <Pagination
          basePath="/supervisor"
          params={{ q: q || undefined }}
          page={result.page}
          pageSize={result.pageSize}
          total={result.total}
          totalPages={result.totalPages}
        />
      </div>
    </>
  );
}
