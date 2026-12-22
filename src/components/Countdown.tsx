"use client";

import { useEffect, useState } from "react";

const two = (n: number) => String(n).padStart(2, "0");

function format(ms: number) {
  const s = Math.max(0, Math.floor(Math.abs(ms) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${two(m)}m` : `${m}m ${two(s % 60)}s`;
}

/** Live "time left" until `until` (the escalation deadline). Shows "overdue" once it has passed. */
export default function Countdown({ until, serverNow }: { until: string; serverNow: string }) {
  const [offset] = useState(() => new Date(serverNow).getTime() - Date.now());
  const [now, setNow] = useState(() => Date.now() + offset);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() + offset), 1000);
    return () => clearInterval(t);
  }, [offset]);
  const left = new Date(until).getTime() - now;
  return (
    <span className={`countdown${left <= 0 ? " over" : left < 5 * 60_000 ? " soon" : ""}`} data-testid="countdown">
      {left > 0 ? `${format(left)} left` : `overdue by ${format(left)} · moving up`}
    </span>
  );
}
