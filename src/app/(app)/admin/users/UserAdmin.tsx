"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "@/components/ConfirmDialog";

type U = {
  id: string;
  email: string;
  name: string;
  designation: string | null;
  role: string;
  isActive: boolean;
  mustChangePassword: boolean;
  siteId: string | null;
  site: { id: string; name: string } | null;
};
type Opt = { value: string; label: string };
type Site = { id: string; name: string };

export default function UserAdmin({
  currentUserId,
  isAdmin,
  users,
  sites,
  roles,
}: {
  currentUserId: string;
  isAdmin: boolean;
  users: U[];
  sites: Site[];
  roles: Opt[];
}) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetTarget, setResetTarget] = useState<U | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<U | null>(null);
  const [editTarget, setEditTarget] = useState<U | null>(null);
  const [edit, setEdit] = useState({ name: "", designation: "", email: "", siteId: "", password: "" });
  const [issued, setIssued] = useState<{ name: string; email: string; password: string; expiresAt: string } | null>(null);
  const roleLabel = (r: string) => roles.find((x) => x.value === r)?.label ?? r;
  const closeReset = useCallback(() => setResetTarget(null), []);
  const closeDelete = useCallback(() => setDeleteTarget(null), []);
  const closeEdit = useCallback(() => setEditTarget(null), []);

  const supervisors = users.filter((u) => u.role === "SITE_SUPERVISOR");
  const management = users.filter((u) => u.role !== "SITE_SUPERVISOR");

  async function call(url: string, method: string, body: unknown, ok: string) {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Request failed.");
      setMsg({ kind: "success", text: ok });
      router.refresh();
      return true;
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function doReset() {
    if (!resetTarget) return;
    setBusy(true);
    setMsg(null);
    setIssued(null);
    try {
      const res = await fetch(`/api/admin/users/${resetTarget.id}/reset-password`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Reset failed.");
      setIssued({ name: resetTarget.name, email: resetTarget.email, password: data.tempPassword, expiresAt: data.expiresAtDisplay });
      router.refresh();
    } catch (err) {
      setMsg({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy(false);
      setResetTarget(null);
    }
  }

  async function doDelete() {
    if (!deleteTarget) return;
    const t = deleteTarget;
    await call(`/api/admin/users/${t.id}`, "DELETE", undefined, `${t.name}'s account was deleted. ${t.email} can be used for a new account.`);
    setDeleteTarget(null);
  }

  function openEdit(u: U) {
    setEdit({ name: u.name, designation: u.designation ?? "", email: u.email, siteId: u.siteId ?? "", password: "" });
    setEditTarget(u);
  }

  async function doEdit() {
    if (!editTarget) return;
    const t = editTarget;
    const body: Record<string, string> = {};
    if (edit.name.trim() !== t.name) body.name = edit.name;
    if (edit.designation.trim() !== (t.designation ?? "")) body.designation = edit.designation;
    if (edit.email.trim().toLowerCase() !== t.email) body.email = edit.email;
    if (edit.siteId && edit.siteId !== t.siteId) body.siteId = edit.siteId;
    if (edit.password) body.password = edit.password;
    if (Object.keys(body).length === 0) {
      setEditTarget(null);
      return;
    }
    if (await call(`/api/admin/users/${t.id}`, "PATCH", body, `${edit.name.trim() || t.name} updated.`)) setEditTarget(null);
  }

  async function onCreate(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const body = Object.fromEntries(new FormData(form).entries());
    if (await call("/api/admin/users", "POST", body, `Account for ${body.email} created.`)) form.reset();
  }

  const statusCell = (u: U) => (
    <td data-label="Status">
      {u.isActive ? "Active" : <span className="inactive">Deactivated</span>}
      {u.mustChangePassword && <div className="muted small">Must change password</div>}
    </td>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">Accounts</p>
          <h1>Supervisor accounts</h1>
          <div className="muted">
            Site supervisors cannot sign up themselves. Create their accounts here, and change their e-mail, password or
            site, or delete them, whenever needed.
          </div>
        </div>
      </div>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}
      {issued && (
        <div className="alert info" data-testid="temp-password-panel">
          <strong>Temporary password for {issued.name}</strong> ({issued.email}):
          <div style={{ margin: "8px 0" }}>
            <span className="temp-password" data-testid="temp-password">{issued.password}</span>
          </div>
          Give it to the user privately. It is shown <strong>only once</strong>, works until {issued.expiresAt}, and
          the user must choose a new password when they sign in. Their existing sessions have been signed out.
          <div style={{ marginTop: 8 }}>
            <button className="btn small secondary" onClick={() => setIssued(null)}>
              Done – hide password
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={!!resetTarget}
        title={`Reset password for ${resetTarget?.name ?? ""}?`}
        confirmLabel="Reset password"
        busy={busy}
        onConfirm={doReset}
        onCancel={closeReset}
      >
        <p>
          A one-time temporary password will be generated. {resetTarget?.email} will be signed out everywhere and must
          set a new password at next sign-in.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={!!deleteTarget}
        title={`Delete ${deleteTarget?.name ?? ""}'s account?`}
        confirmLabel="Delete account"
        busy={busy}
        onConfirm={doDelete}
        onCancel={closeDelete}
      >
        <p>
          {deleteTarget?.email} will be signed out and can no longer sign in. Their complaints and chat history stay
          in the system. You can create a new account with the same e-mail later.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={!!editTarget}
        title={`Edit ${editTarget?.name ?? ""}`}
        confirmLabel={busy ? "Saving…" : "Save changes"}
        busy={busy}
        onConfirm={doEdit}
        onCancel={closeEdit}
      >
        <div className="field">
          <label htmlFor="edit-email">E-mail (login)</label>
          <input id="edit-email" type="email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="edit-password">New password (leave empty to keep the current one)</label>
          <input
            id="edit-password"
            type="password"
            minLength={10}
            autoComplete="new-password"
            value={edit.password}
            onChange={(e) => setEdit({ ...edit, password: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="edit-site">Site</label>
          <select id="edit-site" value={edit.siteId} onChange={(e) => setEdit({ ...edit, siteId: e.target.value })}>
            {!edit.siteId && <option value="">— choose a site —</option>}
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="edit-designation">Designation</label>
          <input id="edit-designation" value={edit.designation} onChange={(e) => setEdit({ ...edit, designation: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="edit-name">Name</label>
          <input id="edit-name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          A new e-mail or password signs the supervisor out; a new password must be changed at their next sign-in.
        </p>
      </ConfirmDialog>

      <div className="card">
        <h2>Create supervisor account</h2>
        <form onSubmit={onCreate} className="filters">
          <div>
            <label htmlFor="email">E-mail (login)</label>
            <input id="email" name="email" type="email" required />
          </div>
          <div>
            <label htmlFor="siteId">Site</label>
            <select id="siteId" name="siteId" required defaultValue="">
              <option value="" disabled>
                Select site
              </option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="designation">Designation</label>
            <input id="designation" name="designation" required minLength={2} maxLength={80} defaultValue="Site Supervisor" />
          </div>
          <div>
            <label htmlFor="password">Password (min. 10 chars)</label>
            <input id="password" name="password" type="password" minLength={10} required autoComplete="new-password" />
          </div>
          <div>
            <label htmlFor="name">Name (optional)</label>
            <input id="name" name="name" maxLength={100} placeholder="Shown on complaints" />
          </div>
          <div>
            <button className="btn" type="submit" disabled={busy}>
              Create account
            </button>
          </div>
        </form>
        <p className="muted small" style={{ marginBottom: 0 }}>
          The supervisor signs in with this e-mail and password and is asked to choose their own password the first
          time. Without a name, the account shows the designation and site.
        </p>
      </div>

      <div className="card">
        <h2>Site supervisors ({supervisors.length})</h2>
        <div className="table-wrap">
          <table className="cards">
            <thead>
              <tr>
                <th>Name</th>
                <th>Designation</th>
                <th>E-mail</th>
                <th>Site</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {supervisors.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    No supervisor accounts yet.
                  </td>
                </tr>
              )}
              {supervisors.map((u) => (
                <tr key={u.id}>
                  <td className="card-title" data-label="Name">{u.name}</td>
                  <td data-label="Designation">{u.designation ?? <span className="muted">—</span>}</td>
                  <td data-label="E-mail">{u.email}</td>
                  <td data-label="Site">{u.site?.name ?? <span className="muted">— unassigned —</span>}</td>
                  {statusCell(u)}
                  <td className="actions" style={{ whiteSpace: "nowrap" }}>
                    <button className="btn small" style={{ marginRight: 6 }} disabled={busy} onClick={() => openEdit(u)}>
                      Edit
                    </button>
                    <button className="btn small secondary" style={{ marginRight: 6 }} disabled={busy} onClick={() => setResetTarget(u)}>
                      Reset password
                    </button>
                    <button
                      className="btn small secondary"
                      style={{ marginRight: 6 }}
                      disabled={busy}
                      onClick={() =>
                        call(`/api/admin/users/${u.id}`, "PATCH", { isActive: !u.isActive }, `${u.name} ${u.isActive ? "deactivated" : "reactivated"}.`)
                      }
                    >
                      {u.isActive ? "Deactivate" : "Reactivate"}
                    </button>
                    <button className="btn small danger" disabled={busy} onClick={() => setDeleteTarget(u)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {isAdmin && (
        <div className="card">
          <h2>Management accounts ({management.length})</h2>
          <p className="muted small" style={{ marginTop: 0 }}>
            Management accounts are set up by the system administrator. Each person edits their own name, e-mail,
            designation and password on My profile.
          </p>
          <div className="table-wrap">
            <table className="cards">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Designation</th>
                  <th>E-mail</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {management.map((u) => (
                  <tr key={u.id}>
                    <td className="card-title" data-label="Name">{u.name}</td>
                    <td data-label="Designation">{u.designation ?? <span className="muted">—</span>}</td>
                    <td data-label="E-mail">{u.email}</td>
                    <td data-label="Role">{roleLabel(u.role)}</td>
                    {statusCell(u)}
                    <td className="actions" style={{ whiteSpace: "nowrap" }}>
                      {u.id !== currentUserId && (
                        <>
                          <button className="btn small secondary" style={{ marginRight: 6 }} disabled={busy} onClick={() => setResetTarget(u)}>
                            Reset password
                          </button>
                          <button
                            className={`btn small ${u.isActive ? "danger" : "secondary"}`}
                            disabled={busy}
                            onClick={() =>
                              call(`/api/admin/users/${u.id}`, "PATCH", { isActive: !u.isActive }, `${u.name} ${u.isActive ? "deactivated" : "reactivated"}.`)
                            }
                          >
                            {u.isActive ? "Deactivate" : "Reactivate"}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
