"use client";

import { useRouter } from "next/navigation";

/** Returns to the previous page in the app, or to `fallback` when opened directly (e.g. from a phone alert). */
export default function BackButton({ fallback }: { fallback: string }) {
  const router = useRouter();
  function onClick(e: React.MouseEvent<HTMLAnchorElement>) {
    let sameSite = false;
    try {
      sameSite = !!document.referrer && new URL(document.referrer).origin === window.location.origin;
    } catch {
      /* ignore */
    }
    if (sameSite && window.history.length > 1) {
      e.preventDefault();
      router.back();
    }
  }
  return (
    <a href={fallback} onClick={onClick} className="btn secondary small back-btn">
      <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
      Back
    </a>
  );
}
