import Link from "next/link";
import { PAGE_SIZES } from "@/lib/complaints";

/** Numbered pager whose links keep every current filter (status, site, search, page size). */
export default function Pagination({
  basePath,
  params,
  page,
  pageSize,
  total,
  totalPages,
}: {
  basePath: string;
  params: Record<string, string | undefined>;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}) {
  const href = (p: number) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
    if (pageSize !== PAGE_SIZES[0]) sp.set("pageSize", String(pageSize));
    if (p > 1) sp.set("page", String(p));
    const qs = sp.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);

  // 1 … 4 5 [6] 7 8 … 20
  const pages: (number | "gap")[] = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || Math.abs(p - page) <= 2) pages.push(p);
    else if (pages[pages.length - 1] !== "gap") pages.push("gap");
  }

  return (
    <div className="pager" data-testid="pager">
      <div className="muted small" data-testid="pager-summary">
        {`Showing ${from.toLocaleString("en-US")}–${to.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`}
      </div>
      {totalPages > 1 && (
        <nav className="pager-links" aria-label="Pages">
          {page > 1 ? <Link href={href(page - 1)}>‹ Prev</Link> : <span className="disabled">‹ Prev</span>}
          {pages.map((p, i) =>
            p === "gap" ? (
              <span key={`g${i}`} className="gap">
                …
              </span>
            ) : p === page ? (
              <span key={p} className="current" aria-current="page">
                {p}
              </span>
            ) : (
              <Link key={p} href={href(p)}>
                {p}
              </Link>
            ),
          )}
          {page < totalPages ? <Link href={href(page + 1)}>Next ›</Link> : <span className="disabled">Next ›</span>}
        </nav>
      )}
      <form method="get" action={basePath}>
        {Object.entries(params).map(([k, v]) => (v ? <input key={k} type="hidden" name={k} value={v} /> : null))}
        <label htmlFor="pageSize" className="small muted" style={{ margin: 0, fontWeight: 400 }}>
          Per page
        </label>
        <select id="pageSize" name="pageSize" defaultValue={String(pageSize)}>
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <button className="btn small secondary" type="submit">
          Go
        </button>
      </form>
    </div>
  );
}
