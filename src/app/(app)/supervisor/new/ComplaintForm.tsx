"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function ComplaintForm({
  site,
  categories,
  supplyTypes,
}: {
  site: string;
  categories: { value: string; label: string }[];
  supplyTypes: { value: string; label: string }[];
}) {
  const [category, setCategory] = useState("");
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const f = new FormData(e.currentTarget);
    try {
      const res = await fetch("/api/complaints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: f.get("title"),
          category: f.get("category"),
          supplyType: f.get("supplyType") ?? undefined,
          description: f.get("description"),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not submit the complaint.");
      router.push(`/complaints/${data.complaint.id}?created=1`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit}>
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="field">
        <label htmlFor="site">Site</label>
        <input id="site" value={site} readOnly aria-readonly="true" />
      </div>
      <div className="field">
        <label htmlFor="title">Title</label>
        <input id="title" name="title" required minLength={3} maxLength={150} placeholder="e.g. Printer ink has run out" />
      </div>
      <div className="field">
        <label htmlFor="category">Category</label>
        <select id="category" name="category" required value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="" disabled>
            Select a category
          </option>
          {categories.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </div>
      {category === "STOCK_SUPPLIES" && (
        <div className="field">
          <label htmlFor="supplyType">Type of supplies</label>
          <select id="supplyType" name="supplyType" required defaultValue="">
            <option value="" disabled>
              Select stationery or housekeeping
            </option>
            {supplyTypes.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="field">
        <label htmlFor="description">Description</label>
        <textarea id="description" name="description" required minLength={3} maxLength={4000} />
      </div>
      <button className="btn" type="submit" disabled={busy}>
        {busy ? "Submitting…" : "Submit complaint"}
      </button>
    </form>
  );
}
