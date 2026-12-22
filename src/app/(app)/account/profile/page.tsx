import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { ROLE_LABELS, isManagementTeam } from "@/lib/constants";
import { formatKarachi } from "@/lib/time";
import ProfileForm from "./ProfileForm";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const user = await requireUser();
  const row = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    select: { createdAt: true, passwordChangedAt: true, designation: true },
  });
  const mgmt = isManagementTeam(user.role);
  const initials = user.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">My profile</p>
          <h1>Your account</h1>
          <div className="muted">
            {mgmt ? "Update your name, e-mail, designation and password." : "Your account is managed by the management team."}
          </div>
        </div>
      </div>

      <div className="profile-grid">
        <div className="card profile-card">
          <span className="avatar xl">{initials}</span>
          <h2 style={{ margin: "10px 0 2px" }}>{user.name}</h2>
          <div className="muted">{user.email}</div>
          <span className="role-pill">{ROLE_LABELS[user.role]}</span>
          <dl className="detail-grid compact">
            <dt>Designation</dt>
            <dd>{row.designation ?? <span className="muted">Not set</span>}</dd>
            {user.site && (
              <>
                <dt>Site</dt>
                <dd>{user.site.name}</dd>
              </>
            )}
            <dt>Member since</dt>
            <dd>{formatKarachi(row.createdAt)}</dd>
            <dt>Password changed</dt>
            <dd>{row.passwordChangedAt ? formatKarachi(row.passwordChangedAt) : "Not yet"}</dd>
          </dl>
          <Link href="/account/password" className="btn secondary" style={{ width: "100%", textAlign: "center" }}>
            Change password
          </Link>
        </div>

        <div className="card">
          {mgmt ? (
            <>
              <h2>Edit details</h2>
              <ProfileForm name={user.name} email={user.email} designation={row.designation ?? ""} />
              <p className="muted small" style={{ marginBottom: 0 }}>
                Your role is set by the system administrator. Use Change password to set a new password.
              </p>
            </>
          ) : (
            <>
              <h2>Account details</h2>
              <p className="muted" style={{ marginTop: 0 }}>
                Your name, e-mail, designation and site are managed by the management team. If anything needs to
                change, ask them and they will update it for you.
              </p>
            </>
          )}
        </div>
      </div>
    </>
  );
}
