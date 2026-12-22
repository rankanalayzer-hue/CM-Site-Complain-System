import { randomUUID } from "node:crypto";
import type { NotificationType, PushJobKind, Role } from "@prisma/client";
import { prisma, type Db } from "./db";
import { MANAGEMENT_ROLES } from "./constants";
import { formatKarachi } from "./time";
import { notFound } from "./errors";
import type { SessionUser } from "./auth";
import { enqueuePushForNotifications, type PushContent } from "./push/enqueue";

export type NotificationPayload = {
  type: NotificationType;
  title: string;
  message: string;
  link: string;
  siteId?: string | null;
  complaintId?: string | null;
  externalRef?: string | null;
};

/**
 * Creates one notification per active user holding any of `roles`, and (when
 * `push` is given) a durable push job for each of their subscribed devices.
 * Pass a transaction client so everything commits atomically with the event
 * that caused it (e.g. complaint creation). Source-agnostic: Phase 2 Google
 * review alerts reuse this exact function.
 */
export async function notifyRoles(
  db: Db,
  roles: Role[],
  payload: NotificationPayload,
  push?: { kind: PushJobKind; content: PushContent },
): Promise<number> {
  const recipients = await db.user.findMany({
    where: { role: { in: roles }, isActive: true },
    select: { id: true },
  });
  if (recipients.length === 0) return 0;
  const rows = recipients.map((r) => ({
    id: randomUUID(),
    recipientId: r.id,
    type: payload.type,
    title: payload.title,
    message: payload.message,
    link: payload.link,
    siteId: payload.siteId ?? null,
    complaintId: payload.complaintId ?? null,
    externalRef: payload.externalRef ?? null,
  }));
  const result = await db.notification.createMany({ data: rows });
  if (push) {
    await enqueuePushForNotifications(
      db,
      push.kind,
      rows.map((r) => ({ notificationId: r.id, userId: r.recipientId })),
      push.content,
    );
  }
  return result.count;
}

/**
 * One in-app notification for each of the given users (and, when `push` is given,
 * a push job for each of their devices). Used for routing, assignment, escalation
 * and the "resolved" notice to the supervisor who submitted the complaint.
 */
export async function notifyUsers(
  db: Db,
  recipientIds: string[],
  payload: NotificationPayload,
  push?: { kind: PushJobKind; content: PushContent },
): Promise<number> {
  const ids = [...new Set(recipientIds)];
  if (ids.length === 0) return 0;
  const rows = ids.map((recipientId) => ({
    id: randomUUID(),
    recipientId,
    type: payload.type,
    title: payload.title,
    message: payload.message,
    link: payload.link,
    siteId: payload.siteId ?? null,
    complaintId: payload.complaintId ?? null,
    externalRef: payload.externalRef ?? null,
  }));
  await db.notification.createMany({ data: rows });
  if (push) {
    await enqueuePushForNotifications(
      db,
      push.kind,
      rows.map((r) => ({ notificationId: r.id, userId: r.recipientId })),
      push.content,
    );
  }
  return rows.length;
}

export function notifyUser(
  db: Db,
  recipientId: string,
  payload: NotificationPayload,
  push?: { kind: PushJobKind; content: PushContent },
) {
  return notifyUsers(db, [recipientId], payload, push);
}

/** Every management role. */
export function notifyManagement(
  db: Db,
  payload: NotificationPayload,
  push?: { kind: PushJobKind; content: PushContent },
) {
  return notifyRoles(db, MANAGEMENT_ROLES, payload, push);
}

export type NotificationDTO = {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  link: string;
  siteName: string | null;
  read: boolean;
  createdAt: string;
  createdAtDisplay: string;
};

export async function listNotifications(
  user: SessionUser,
  take = 50,
  opts: { unreadOnly?: boolean } = {},
): Promise<NotificationDTO[]> {
  const rows = await prisma.notification.findMany({
    where: { recipientId: user.id, ...(opts.unreadOnly ? { readAt: null } : {}) },
    orderBy: { createdAt: "desc" },
    take,
    include: { site: { select: { name: true } } },
  });
  return rows.map((n) => ({
    id: n.id,
    type: n.type,
    title: n.title,
    message: n.message,
    link: n.link,
    siteName: n.site?.name ?? null,
    read: n.readAt !== null,
    createdAt: n.createdAt.toISOString(),
    createdAtDisplay: formatKarachi(n.createdAt),
  }));
}

export function unreadCount(user: SessionUser): Promise<number> {
  return prisma.notification.count({ where: { recipientId: user.id, readAt: null } });
}

export async function markNotificationRead(user: SessionUser, id: string): Promise<void> {
  const { count } = await prisma.notification.updateMany({
    where: { id, recipientId: user.id, readAt: null },
    data: { readAt: new Date() },
  });
  if (count === 0) {
    const exists = await prisma.notification.count({ where: { id, recipientId: user.id } });
    if (!exists) throw notFound("Notification not found.");
  }
}

export async function markAllNotificationsRead(user: SessionUser): Promise<number> {
  const { count } = await prisma.notification.updateMany({
    where: { recipientId: user.id, readAt: null },
    data: { readAt: new Date() },
  });
  return count;
}

/** Opening a complaint marks the viewer's notifications about it as read. */
export async function markComplaintNotificationsRead(userId: string, complaintId: string): Promise<void> {
  await prisma.notification.updateMany({
    where: { recipientId: userId, complaintId, readAt: null },
    data: { readAt: new Date() },
  });
}
