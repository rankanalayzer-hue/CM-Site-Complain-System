import Link from "next/link";
import { requireUser, homePathFor } from "@/lib/session";
import { ROLE_LABELS } from "@/lib/constants";
import { PASSWORD_MIN } from "@/lib/passwords";
import ChangePasswordForm from "./ChangePasswordForm";
import LogoutButton from "@/components/LogoutButton";

export const dynamic = "force-dynamic";

export default async function ChangePasswordPage() {
  // Reachable while a reset is pending; every other page redirects here until the password is changed.
  const user = await requireUser(undefined, { allowPendingPasswordChange: true });
  const forced = user.mustChangePassword;
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="brand">Internal Complaint Management System</span>
          <div className="nav">
            {!forced && <Link href={homePathFor(user)}>← Back to dashboard</Link>}
          </div>
          <div className="userbox">
            <span className="who">
              {user.name} · {ROLE_LABELS[user.role]}
            </span>
            <LogoutButton />
          </div>
        </div>
      </header>
      <main className="container">
        <div className="card" style={{ maxWidth: 520 }}>
          <h1>Change password</h1>
          {forced ? (
            <div className="alert info" data-testid="forced-change">
              Your password was set by an Admin. Choose a new password to continue.
            </div>
          ) : (
            <p className="muted" style={{ marginTop: 0 }}>
              Your other signed-in devices will be signed out.
            </p>
          )}
          <ChangePasswordForm minLength={PASSWORD_MIN} forced={forced} />
        </div>
      </main>
    </>
  );
}
