import { randomBytes } from "node:crypto";
import type { PushJobKind } from "@prisma/client";
import type { Db } from "../db";

export type PushContent = { title: string; body: string; url: string; tag: string };

export const newReceiptToken = () => randomBytes(24).toString("base64url");

/**
 * Queues one push job per subscribed device of each recipient. Called inside the
 * same transaction that writes the in-app notifications, so a committed
 * notification always has its push jobs (and a rolled-back one never does).
 * Nothing here talks to a push service; the worker delivers later.
 */
export async function enqueuePushForNotifications(
  db: Db,
  kind: PushJobKind,
  items: { notificationId: string; userId: string }[],
  content: PushContent,
): Promise<number> {
  if (items.length === 0) return 0;
  const subs = await db.pushSubscription.findMany({
    where: { userId: { in: items.map((i) => i.userId) } },
    select: { id: true, userId: true },
  });
  const data = items.flatMap((item) =>
    subs
      .filter((s) => s.userId === item.userId)
      .map((s) => ({
        kind,
        userId: item.userId,
        subscriptionId: s.id,
        notificationId: item.notificationId,
        ...content,
        receiptToken: newReceiptToken(),
      })),
  );
  if (data.length === 0) return 0;
  const res = await db.pushJob.createMany({ data });
  return res.count;
}
