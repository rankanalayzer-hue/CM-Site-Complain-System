"use client";

import { useEffect } from "react";
import { reconcilePush } from "@/lib/push/client";

/** On each app load, confirm this device's push registration belongs to the signed-in user. */
export default function PushSync() {
  useEffect(() => {
    reconcilePush();
  }, []);
  return null;
}
