import { requireUser } from "@/lib/session";
import { CATEGORIES, CATEGORY_LABELS, SUPPLY_TYPES, SUPPLY_TYPE_LABELS } from "@/lib/constants";
import ComplaintForm from "./ComplaintForm";

export default async function NewComplaintPage() {
  const user = await requireUser(["SITE_SUPERVISOR"]);
  if (!user.site) {
    return <div className="alert error">Your account is not assigned to a site. Please ask an Admin.</div>;
  }
  return (
    <div className="card form-card">
      <p className="eyebrow">Request complaint</p>
      <h1>Report a new issue</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        The right person in management is notified as soon as you submit. You get a notification when it is resolved.
      </p>
      <ComplaintForm
        site={`${user.site.name} — ${user.site.address}`}
        categories={CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABELS[c] }))}
        supplyTypes={SUPPLY_TYPES.map((s) => ({ value: s, label: SUPPLY_TYPE_LABELS[s] }))}
      />
    </div>
  );
}
