"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function ProfileForm({ name, email, designation }: { name: string; email: string; designation: string }) {
  const router = useRouter();
  const [newEmail, setNewEmail] = useState(email);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const emailChanged = newEmail.trim().toLowerCase() !== email;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setMsg(null);
    const f = new FormData(e.currentTarget);
    try {
      const res = await fetch("/api/account/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: f.get("name"), email: f.get("email"), designation: f.get("designation"), currentPassword: f.get("currentPassword") ?? undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not save your profile.");
      setMsg({ ok: true, text: data.changed ? "Profile saved." : "Nothing to change." });
      const pw = e.currentTarget.elements.namedItem("currentPassword") as HTMLInputElement | null;
      if (pw) pw.value = "";
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit}>
      {msg && (
        <div className={`alert ${msg.ok ? "success" : "error"}`} role="status">
          {msg.text}
        </div>
      )}
      <div className="field">
        <label htmlFor="name">Full name</label>
        <input id="name" name="name" defaultValue={name} minLength={2} maxLength={100} required autoComplete="name" />
      </div>
      <div className="field">
        <label htmlFor="designation">Designation</label>
        <input id="designation" name="designation" defaultValue={designation} maxLength={80} placeholder="e.g. Operations Manager" />
      </div>
      <div className="field">
        <label htmlFor="email">E-mail (used to sign in)</label>
        <input
          id="email"
          name="email"
          type="email"
          inputMode="email"
          autoCapitalize="none"
          value={newEmail}
          onChange={(e) => setNewEmail(e.target.value)}
          required
          autoComplete="email"
        />
      </div>
      {emailChanged && (
        <div className="field">
          <label htmlFor="currentPassword">Current password</label>
          <input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required />
          <div className="muted small">Needed to change the e-mail you sign in with.</div>
        </div>
      )}
      <button className="btn" type="submit" disabled={busy}>
        {busy ? "Saving…" : "Save changes"}
      </button>
    </form>
  );
}
