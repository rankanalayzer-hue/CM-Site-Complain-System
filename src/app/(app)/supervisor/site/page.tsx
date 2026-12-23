import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { averageResolutionSeconds, complaintCounts, listComplaints } from "@/lib/complaints";
import { formatDuration } from "@/lib/time";
import ComplaintTable from "@/components/ComplaintTable";
import { Icon } from "@/components/Sidebar";

/** The supervisor's assigned site: details, totals and the latest complaints from everyone at the site. */
export default async function MySitePage() {
  const user = await requireUser(["SITE_SUPERVISOR"]);
  if (!user.site) {
    return <div className="alert error">Your account is not assigned to a site. Please ask an Admin.</div>;
  }
  const [counts, avg, recent, supervisors] = await Promise.all([
    complaintCounts(user),
    averageResolutionSeconds(user),
    listComplaints(user, { pageSize: 25 }),
    prisma.user.count({ where: { siteId: user.site.id, role: "SITE_SUPERVISOR", isActive: true } }),
  ]);

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">My site</p>
          <h1>{user.site.name}</h1>
          <div className="muted">Site code {user.site.code}</div>
        </div>
      </div>

      <div className="site-hero card">
        <span className="site-hero-ico"><Icon name="site" /></span>
        <dl className="detail-grid">
          {user.site.area && <><dt>Area</dt><dd>{user.site.area}</dd></>}
          {user.site.address && <><dt>Address</dt><dd>{user.site.address}</dd></>}
          <dt>Active supervisors</dt>
          <dd>{supervisors}</dd>
        </dl>
      </div>

      <div className="grid stats">
        <div className="stat tone-amber">
          <div className="n">{counts.open}</div>
          <div className="l">Open</div>
        </div>
        <div className="stat tone-green">
          <div className="n">{counts.resolved}</div>
          <div className="l">Resolved</div>
        </div>
        <div className="stat tone-blue">
          <div className="n n-text">{avg === null ? "—" : formatDuration(avg)}</div>
          <div className="l">Average time to resolve</div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Latest complaints at this site</h2>
          <Link href="/supervisor/complaints" className="btn secondary small">
            My complaints
          </Link>
        </div>
        <ComplaintTable complaints={recent.items} view="ALL" showSite={false} />
      </div>
    </>
  );
}
