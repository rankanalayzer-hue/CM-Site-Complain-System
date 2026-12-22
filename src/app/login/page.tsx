import { redirect } from "next/navigation";
import { getCurrentUser, homePathFor } from "@/lib/session";
import { safeNextPath } from "@/lib/redirects";
import LoginForm from "./LoginForm";

export const dynamic = "force-dynamic";

const FEATURES = [
  { t: "Report from any site", d: "Supervisors log issues in seconds, from a phone or a PC." },
  { t: "The right person, instantly", d: "Each complaint goes straight to whoever handles its category." },
  { t: "Every minute tracked", d: "Response, resolve and action times, with automatic escalation." },
];

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNextPath((await searchParams).next);
  const user = await getCurrentUser();
  if (user) redirect(user.mustChangePassword ? homePathFor(user) : (next ?? homePathFor(user)));
  return (
    <div className="auth">
      <section className="auth-hero" aria-hidden="true">
        <div className="auth-hero-inner">
          <div className="auth-emblem">
            <img src="/brand/cm-emblem.webp" alt="" width={96} height={86} />
          </div>
          <p className="auth-kicker">CM Services Pvt. Ltd.</p>
          <h2 className="auth-headline">
            Internal complaints,
            <br />
            <span>resolved faster.</span>
          </h2>
          <ul className="auth-features">
            {FEATURES.map((f) => (
              <li key={f.t}>
                <span className="tick">✓</span>
                <div>
                  <b>{f.t}</b>
                  <div>{f.d}</div>
                </div>
              </li>
            ))}
          </ul>
          <p className="auth-tagline">Smart Mobility. Clean Future</p>
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-card">
          <img className="auth-logo" src="/brand/cm-logo.webp" alt="CM Services Pvt. Ltd." width={220} height={206} />
          <h1>Welcome back</h1>
          <p className="muted auth-sub">
            {next ? "Sign in to open the requested page." : "Sign in to the Internal Complaint Management System."}
          </p>
          <LoginForm next={next} />
          <p className="auth-foot">Internal use only · Each person signs in with their own account.</p>
        </div>
      </section>
    </div>
  );
}
