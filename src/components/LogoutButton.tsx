"use client";

import { useState } from "react";
import { currentSubscription } from "@/lib/push/client";

/**
 * Explicit sign-out also detaches this device from phone notifications, so a
 * shared phone never receives the previous user's alerts.
 */
export default function LogoutButton({ className = "linkbtn" }: { className?: string }) {
  const [busy, setBusy] = useState(false);
  async function onClick() {
    if (busy) return;
    setBusy(true);
    const sub = await currentSubscription(1500);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ endpoint: sub?.endpoint ?? null }),
      });
    } catch {
      /* still leave */
    }
    await sub?.unsubscribe().catch(() => false);
    window.location.assign("/login");
  }
  return (
    <button className={className} type="button" onClick={onClick} disabled={busy}>
      {busy ? "Signing out…" : "Sign out"}
    </button>
  );
}
