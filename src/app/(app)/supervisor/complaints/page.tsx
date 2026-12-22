import Link from "next/link";
import { requireUser } from "@/lib/session";
import { complaintCounts, listComplaints, normalizePageSize, normalizeStatus } from "@/lib/complaints";
import ComplaintTable from "@/components/ComplaintTable";
import Pagination from "@/components/Pagination";
import AutoRefresh from "@/components/AutoRefresh";

type SP = Promise<{ status?: string; q?: string; page?: string; pageSize?: string }>;

/** Every complaint this supervisor has submitted, with its status. */
export default async function MyComplaintsPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser(["SITE_SUPERVISOR"]);
  const sp = await searchParams;
  const status = normalizeStatus(sp.status);
  const view = status ?? "ALL";
  const q = sp.q ?? "";
  const pageSize = normalizePageSize(sp.pageSize);

  const [counts, result] = await Promise.all([
    complaintCounts(user, null, { mine: true }),
    listComplaints(user, { status, q, page: sp.page, pageSize, mine: true }),
  ]);
  const tab = (s: string) => {
    const p = new URLSearchParams();
    if (s !== "all") p.set("status", s);
    if (q) p.set("q", q);
    if (pageSize !== 25) p.set("pageSize", String(pageSize));
    const qs = p.toString();
    return `/supervisor/complaints${qs ? `?${qs}` : ""}`;
  };

  return (
    <>
      <AutoRefresh />
      <div className="page-head">
        <div>
          <p className="eyebrow">My complaints</p>
          <h1>Complaints you submitted</h1>
          <div className="muted">Open ones are with management. Once the problem is fixed, open the complaint and mark it Resolved.</div>
        </div>
        <Link className="btn" href="/supervisor/new">
          + Request complaint
        </Link>
      </div>

      <div className="card">
        <div className="tabs">
          <Link href={tab("all")} className={view === "ALL" ? "active" : undefined}>
            All ({counts.open + counts.resolved})
          </Link>
          <Link href={tab("open")} className={view === "OPEN" ? "active" : undefined}>
            Unresolved ({counts.open})
          </Link>
          <Link href={tab("resolved")} className={view === "RESOLVED" ? "active" : undefined}>
            Resolved ({counts.resolved})
          </Link>
        </div>
        <form className="filters" style={{ marginBottom: 14 }}>
          {status && <input type="hidden" name="status" value={status.toLowerCase()} />}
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
        <ComplaintTable complaints={result.items} view={view} showSite={false} />
        <Pagination
          basePath="/supervisor/complaints"
          params={{ status: status?.toLowerCase(), q: q || undefined }}
          page={result.page}
          pageSize={result.pageSize}
          total={result.total}
          totalPages={result.totalPages}
        />
      </div>
    </>
  );
}
