import type { ChatMessageKind, Prisma, Role } from "@prisma/client";
import { prisma } from "./db";
import { isManagementTeam, ROLE_LABELS } from "./constants";
import { AppError, badRequest, forbidden, notFound } from "./errors";
import { formatKarachi } from "./time";
import type { SessionUser } from "./auth";
import { CHAT_MAX_FILE_BYTES, INLINE_IMAGE_TYPES, cleanFileName, kindForFile, saveChatFile } from "./chat-files";

/**
 * Chat between management and site supervisors.
 * - Shared groups: "Sites & Management" (every supervisor + Admin, Senior Manager, GM, HR) and
 *   "Management Team" (Admin, Senior Manager, GM, HR and the Director, Sir Sharjeel).
 * - Supervisor group: every supervisor has one with Admin, Senior Manager, GM and HR.
 *   A supervisor only ever reaches their own; the Director is not in these.
 * - Personal chat: exactly two people, nobody else can see it.
 *   Never supervisor to supervisor, and never between a supervisor and the Director.
 * - Messages can carry a photo, document, voice message, location or live location, and can be forwarded.
 * - Edit: own message, first minute only.  Delete for me: any message, any time.
 *   Delete for everyone: own message, within 60 hours (WhatsApp's limit).
 *   Pin: up to 3 pinned per chat (pinning a 4th unpins the oldest); pins last 24 hours, 7 days or 30 days.
 */
export const CHAT_EDIT_WINDOW_MS = 60 * 1000;
export const CHAT_DELETE_FOR_EVERYONE_MS = 60 * 60 * 60 * 1000;
export const CHAT_MAX_PINS = 3;
export const CHAT_MAX_LENGTH = 2000;
export const CHAT_PIN_DURATIONS = { "24h": 24 * 3600 * 1000, "7d": 7 * 24 * 3600 * 1000, "30d": 30 * 24 * 3600 * 1000 } as const;
export type PinDuration = keyof typeof CHAT_PIN_DURATIONS;
const HISTORY_LIMIT = 300;
export const LIVE_LOCATION_MINUTES = [15, 60, 480] as const;

/** Roles in each supervisor's own group chat (the Director is not). */
export const SUPERVISOR_GROUP_ROLES: Role[] = ["ADMIN", "SENIOR_MANAGER", "GM", "HR"];

export const CHAT_GROUPS = {
  ALL_STAFF: {
    title: "Sites & Management",
    subtitle: "Group · All site supervisors, Admin, Senior Manager, GM and HR",
    initials: "SM",
    roles: ["SITE_SUPERVISOR", "ADMIN", "SENIOR_MANAGER", "GM", "HR"] as Role[],
  },
  MANAGEMENT: {
    title: "Management Team",
    subtitle: "Group · Admin, Senior Manager, GM, HR, QA and Sir Sharjeel (Director)",
    initials: "MT",
    roles: ["ADMIN", "SENIOR_MANAGER", "GM", "HR", "DIRECTOR", "QA"] as Role[],
  },
} as const;
export type GroupKey = keyof typeof CHAT_GROUPS;
export const isGroupKey = (k: string): k is GroupKey => k in CHAT_GROUPS;
const groupsFor = (role: Role) => (Object.keys(CHAT_GROUPS) as GroupKey[]).filter((k) => CHAT_GROUPS[k].roles.includes(role));
const inSupervisorGroups = (role: Role) => SUPERVISOR_GROUP_ROLES.includes(role);

export type ChatFileDTO = { url: string; name: string; type: string; size: number; durationSec: number | null; inline: boolean };
export type ChatLocationDTO = {
  lat: number;
  lng: number;
  accuracy: number | null;
  at: string;
  time: string;
  live: boolean;
  liveUntil: string | null;
};

export type ChatMessageDTO = {
  id: string;
  kind: ChatMessageKind;
  body: string | null;
  forwarded: boolean;
  file: ChatFileDTO | null;
  location: ChatLocationDTO | null;
  senderName: string;
  senderRole: string;
  mine: boolean;
  createdAt: string;
  time: string;
  edited: boolean;
  deleted: boolean;
  pinned: boolean;
  pinnedUntil: string | null;
  pinnedBy: string | null;
  /** The server's deadlines; the screen hides the option once they pass. */
  editableUntil: string | null;
  deletableForEveryoneUntil: string | null;
};

export type ChatThreadView = {
  kind: "group" | "direct";
  /** Where this chat can be reached when forwarding: "group:KEY", "sup:<id>" or "dm:<id>". */
  target: string;
  /** API path for reading and sending in this chat. */
  apiPath: string;
  title: string;
  subtitle: string;
  initials: string;
  readOnly: boolean;
  readOnlyReason: string | null;
  /** Group chats: the supervisor the chat belongs to. */
  supervisor?: { id: string; name: string; site: string | null; active: boolean };
  /** Personal chats: the other person. */
  peer?: { id: string; name: string; role: string; site: string | null; active: boolean };
  messages: ChatMessageDTO[];
  pinned: ChatMessageDTO[];
  serverNow: string;
};

export type ChatListItem = {
  /** "group:KEY" for the shared groups, "sup:<id>" for a supervisor's group. */
  target: string;
  href: string;
  initials: string;
  supervisorId: string;
  name: string;
  site: string | null;
  active: boolean;
  lastMessage: string | null;
  lastMessageAt: string | null;
  lastMessageTime: string | null;
  unread: number;
};

export type DirectListItem = {
  userId: string;
  name: string;
  role: string;
  site: string | null;
  active: boolean;
  lastMessage: string | null;
  lastMessageAt: string | null;
  lastMessageTime: string | null;
  unread: number;
};

export function roleLabel(role: Role): string {
  return ROLE_LABELS[role];
}

const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");

/**
 * Who may have a personal chat: never two supervisors, and the Director only with the management team
 * (Admin, Senior Manager, GM, HR, QA) — never with a supervisor. QA chats with everyone else too.
 */
export function canChatDirectly(a: Role, b: Role): boolean {
  if (a === "DIRECTOR" || b === "DIRECTOR") return isManagementTeam(a) && isManagementTeam(b);
  return isManagementTeam(a) || isManagementTeam(b);
}

export const directKeyFor = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** Threads `user` takes part in (group chats they belong to, and their own personal chats). */
function threadsOf(user: SessionUser): Prisma.ChatThreadWhereInput {
  const or: Prisma.ChatThreadWhereInput[] = [{ userAId: user.id }, { userBId: user.id }];
  if (inSupervisorGroups(user.role)) or.push({ supervisorId: { not: null } });
  else if (user.role === "SITE_SUPERVISOR") or.push({ supervisorId: user.id });
  const groups = groupsFor(user.role);
  if (groups.length) or.push({ groupKey: { in: groups } });
  return { OR: or };
}

/** The supervisor whose group chat `user` may open, or a 403/404. */
async function chatSupervisor(user: SessionUser, supervisorId: string) {
  if (!inSupervisorGroups(user.role) && supervisorId !== user.id) throw forbidden("You can only open your own chat.");
  const sup = await prisma.user.findUnique({
    where: { id: supervisorId },
    select: { id: true, name: true, role: true, isActive: true, site: { select: { name: true } } },
  });
  if (!sup || sup.role !== "SITE_SUPERVISOR") throw notFound("Chat not found.");
  return sup;
}

/** The other person of a personal chat, if `user` is allowed to chat with them. */
async function chatPeer(user: SessionUser, otherId: string) {
  if (otherId === user.id) throw badRequest("You cannot start a chat with yourself.");
  const other = await prisma.user.findUnique({
    where: { id: otherId },
    select: { id: true, name: true, role: true, isActive: true, site: { select: { name: true } } },
  });
  if (!other) throw notFound("Person not found.");
  if (!canChatDirectly(user.role, other.role))
    throw forbidden(
      user.role === "DIRECTOR" || other.role === "DIRECTOR"
        ? "Only Admin, Senior Manager, GM and HR can message the Director personally."
        : "Supervisors can only chat personally with management.",
    );
  return other;
}

/** A message the user can act on: it must be in a chat they belong to and not hidden for them. */
async function messageFor(user: SessionUser, messageId: string) {
  const msg = await prisma.chatMessage.findFirst({
    where: { id: messageId, thread: threadsOf(user), hiddenFor: { none: { userId: user.id } } },
  });
  if (!msg) throw notFound("Message not found.");
  return msg;
}

type Row = {
  id: string;
  kind: ChatMessageKind;
  forwarded: boolean;
  fileKey: string | null;
  fileName: string | null;
  fileType: string | null;
  fileSize: number | null;
  durationSec: number | null;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  locationAt: Date | null;
  liveUntil: Date | null;
  body: string;
  senderId: string;
  senderRole: Role;
  createdAt: Date;
  editedAt: Date | null;
  deletedAt: Date | null;
  pinnedUntil: Date | null;
  sender: { name: string };
  pinnedBy: { name: string } | null;
};

function toDTO(m: Row, user: SessionUser, now: number): ChatMessageDTO {
  const mine = m.senderId === user.id;
  const deleted = m.deletedAt !== null;
  const pinned = !deleted && m.pinnedUntil !== null && m.pinnedUntil.getTime() > now;
  const sent = m.createdAt.getTime();
  const fileType = m.fileType ?? "application/octet-stream";
  return {
    id: m.id,
    kind: m.kind,
    forwarded: m.forwarded && !deleted,
    file:
      !deleted && m.fileKey
        ? {
            url: `/api/chat/files/${m.id}`,
            name: m.fileName ?? "file",
            type: fileType,
            size: m.fileSize ?? 0,
            durationSec: m.durationSec,
            inline: m.kind === "IMAGE" && INLINE_IMAGE_TYPES.includes(fileType),
          }
        : null,
    location:
      !deleted && m.lat !== null && m.lng !== null
        ? {
            lat: m.lat,
            lng: m.lng,
            accuracy: m.accuracy,
            at: (m.locationAt ?? m.createdAt).toISOString(),
            time: formatKarachi(m.locationAt ?? m.createdAt),
            live: m.kind === "LIVE_LOCATION" && !!m.liveUntil && m.liveUntil.getTime() > now,
            liveUntil: m.kind === "LIVE_LOCATION" && m.liveUntil ? m.liveUntil.toISOString() : null,
          }
        : null,
    body: deleted ? null : m.body || null,
    senderName: m.sender.name,
    senderRole: roleLabel(m.senderRole),
    mine,
    createdAt: m.createdAt.toISOString(),
    time: formatKarachi(m.createdAt),
    edited: m.editedAt !== null && !deleted,
    deleted,
    pinned,
    pinnedUntil: pinned ? m.pinnedUntil!.toISOString() : null,
    pinnedBy: pinned ? (m.pinnedBy?.name ?? null) : null,
    editableUntil:
      mine && !deleted && m.kind !== "LOCATION" && m.kind !== "LIVE_LOCATION" && now < sent + CHAT_EDIT_WINDOW_MS ? new Date(sent + CHAT_EDIT_WINDOW_MS).toISOString() : null,
    deletableForEveryoneUntil:
      mine && !deleted && now < sent + CHAT_DELETE_FOR_EVERYONE_MS
        ? new Date(sent + CHAT_DELETE_FOR_EVERYONE_MS).toISOString()
        : null,
  };
}

const rowInclude = { sender: { select: { name: true } }, pinnedBy: { select: { name: true } } } as const;

/** Latest messages (minus those the user deleted for themselves) and live pins. Marks the chat read. */
async function loadThread(user: SessionUser, threadId: string | null, now: number) {
  if (!threadId) return { messages: [], pinned: [] };
  const rows = (
    await prisma.chatMessage.findMany({
      where: { threadId, hiddenFor: { none: { userId: user.id } } },
      orderBy: { createdAt: "desc" },
      take: HISTORY_LIMIT,
      include: rowInclude,
    })
  ).reverse();
  await prisma.chatRead.upsert({
    where: { threadId_userId: { threadId, userId: user.id } },
    update: { lastReadAt: new Date(now) },
    create: { threadId, userId: user.id, lastReadAt: new Date(now) },
  });
  const pinnedRows = await prisma.chatMessage.findMany({
    where: { threadId, deletedAt: null, pinnedUntil: { gt: new Date(now) }, hiddenFor: { none: { userId: user.id } } },
    orderBy: { pinnedAt: "desc" },
    take: CHAT_MAX_PINS,
    include: rowInclude,
  });
  return { messages: rows.map((r) => toDTO(r, user, now)), pinned: pinnedRows.map((r) => toDTO(r, user, now)) };
}

/** Opens a supervisor's group chat. */
export async function getChat(user: SessionUser, supervisorId: string): Promise<ChatThreadView> {
  const sup = await chatSupervisor(user, supervisorId);
  const thread = await prisma.chatThread.findUnique({ where: { supervisorId } });
  const now = Date.now();
  const isOwn = user.id === sup.id;
  return {
    kind: "group",
    target: `sup:${sup.id}`,
    apiPath: `/api/chat/${sup.id}`,
    title: isOwn ? "Management group" : sup.name,
    subtitle: isOwn
      ? "Group · You, Admin, Senior Manager, GM and HR"
      : `Group · ${sup.site?.name ?? "No site"} · Site Supervisor · with management${sup.isActive ? "" : " · deactivated"}`,
    initials: isOwn ? "CM" : initialsOf(sup.name),
    readOnly: !sup.isActive,
    readOnlyReason: sup.isActive ? null : "This supervisor's account is deactivated. The chat is read-only.",
    supervisor: { id: sup.id, name: sup.name, site: sup.site?.name ?? null, active: sup.isActive },
    ...(await loadThread(user, thread?.id ?? null, now)),
    serverNow: new Date(now).toISOString(),
  };
}

/** Opens the personal chat between `user` and `otherId`. */
export async function getDirectChat(user: SessionUser, otherId: string): Promise<ChatThreadView> {
  const other = await chatPeer(user, otherId);
  const thread = await prisma.chatThread.findUnique({ where: { directKey: directKeyFor(user.id, other.id) } });
  const now = Date.now();
  const role = roleLabel(other.role);
  return {
    kind: "direct",
    target: `dm:${other.id}`,
    apiPath: `/api/chat/direct/${other.id}`,
    title: other.name,
    subtitle: `Personal chat · ${role}${other.site ? ` · ${other.site.name}` : ""}${other.isActive ? "" : " · deactivated"}`,
    initials: initialsOf(other.name),
    readOnly: !other.isActive,
    readOnlyReason: other.isActive ? null : "This account is deactivated. The chat is read-only.",
    peer: { id: other.id, name: other.name, role, site: other.site?.name ?? null, active: other.isActive },
    ...(await loadThread(user, thread?.id ?? null, now)),
    serverNow: new Date(now).toISOString(),
  };
}

/** Opens a shared group chat ("ALL_STAFF" or "MANAGEMENT"). */
export async function getGroupChat(user: SessionUser, key: string): Promise<ChatThreadView> {
  const group = groupFor(user, key);
  const thread = await prisma.chatThread.findUnique({ where: { groupKey: key } });
  const now = Date.now();
  return {
    kind: "group",
    target: `group:${key}`,
    apiPath: `/api/chat/group/${key}`,
    title: group.title,
    subtitle: group.subtitle,
    initials: group.initials,
    readOnly: false,
    readOnlyReason: null,
    ...(await loadThread(user, thread?.id ?? null, now)),
    serverNow: new Date(now).toISOString(),
  };
}

function groupFor(user: SessionUser, key: string) {
  if (!isGroupKey(key)) throw notFound("Chat not found.");
  const group = CHAT_GROUPS[key];
  if (!group.roles.includes(user.role)) throw forbidden("You are not a member of this group.");
  return group;
}

function cleanBody(raw: unknown): string {
  if (typeof raw !== "string") throw badRequest("Type a message.");
  const body = raw.replace(/\r\n/g, "\n").trim();
  if (!body) throw badRequest("Type a message.");
  if (body.length > CHAT_MAX_LENGTH) throw badRequest(`Messages can be at most ${CHAT_MAX_LENGTH} characters.`);
  return body;
}

type MessageData = Omit<Prisma.ChatMessageUncheckedCreateInput, "threadId" | "senderId" | "senderRole" | "createdAt">;

async function postTo(user: SessionUser, threadId: string, data: MessageData): Promise<ChatMessageDTO> {
  const now = new Date();
  const msg = await prisma.$transaction(async (tx) => {
    const m = await tx.chatMessage.create({
      data: { ...data, threadId, senderId: user.id, senderRole: user.role, createdAt: now },
      include: rowInclude,
    });
    await tx.chatThread.update({ where: { id: threadId }, data: { lastMessageAt: now } });
    // Your own message counts as read by you.
    await tx.chatRead.upsert({
      where: { threadId_userId: { threadId, userId: user.id } },
      update: { lastReadAt: now },
      create: { threadId, userId: user.id, lastReadAt: now },
    });
    return m;
  });
  return toDTO(msg, user, now.getTime());
}

/**
 * The thread behind a chat address ("group:KEY", "sup:<id>" or "dm:<id>") that `user` may write to,
 * created on first use.
 */
async function writableThread(user: SessionUser, target: string): Promise<string> {
  const [type, id] = [target.slice(0, target.indexOf(":")), target.slice(target.indexOf(":") + 1)];
  if (type === "group") {
    groupFor(user, id);
    return (await prisma.chatThread.upsert({ where: { groupKey: id }, update: {}, create: { groupKey: id } })).id;
  }
  if (type === "sup") {
    const sup = await chatSupervisor(user, id);
    if (!sup.isActive) throw new AppError(409, "This supervisor's account is deactivated, so the chat is read-only.");
    return (await prisma.chatThread.upsert({ where: { supervisorId: id }, update: {}, create: { supervisorId: id } })).id;
  }
  if (type === "dm") {
    const other = await chatPeer(user, id);
    if (!other.isActive) throw new AppError(409, "This account is deactivated, so the chat is read-only.");
    const [userAId, userBId] = user.id < other.id ? [user.id, other.id] : [other.id, user.id];
    const directKey = directKeyFor(user.id, other.id);
    return (await prisma.chatThread.upsert({ where: { directKey }, update: {}, create: { directKey, userAId, userBId } })).id;
  }
  throw badRequest("Unknown chat.");
}

/** What can be sent: text, a file (photo, document, voice) with an optional caption, or a location. */
export type SendInput = {
  body?: unknown;
  file?: { data: Buffer; name: string; type: string; voice?: boolean; durationSec?: unknown } | null;
  location?: { lat: unknown; lng: unknown; accuracy?: unknown; liveMinutes?: unknown } | null;
};

function cleanCoords(l: { lat: unknown; lng: unknown; accuracy?: unknown }) {
  const lat = Number(l.lat);
  const lng = Number(l.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
    throw badRequest("Location is not valid.");
  const acc = Number(l.accuracy);
  return { lat, lng, accuracy: Number.isFinite(acc) && acc >= 0 ? Math.round(acc) : null };
}

async function messageData(input: SendInput): Promise<MessageData> {
  const caption = typeof input.body === "string" ? input.body.replace(/\r\n/g, "\n").trim() : "";
  if (caption.length > CHAT_MAX_LENGTH) throw badRequest(`Messages can be at most ${CHAT_MAX_LENGTH} characters.`);
  if (input.file) {
    if (input.file.data.length > CHAT_MAX_FILE_BYTES) throw badRequest("Files can be at most 16 MB.");
    const kind = kindForFile(input.file.type, !!input.file.voice);
    const fileKey = await saveChatFile(input.file.data);
    const dur = Number(input.file.durationSec);
    return {
      kind,
      body: kind === "VOICE" ? "" : caption,
      fileKey,
      fileName: cleanFileName(input.file.name || (kind === "VOICE" ? "voice-message" : "file")),
      fileType: input.file.type.split(";")[0]!.trim().toLowerCase(),
      fileSize: input.file.data.length,
      durationSec: Number.isFinite(dur) && dur > 0 ? Math.min(Math.round(dur), 3600) : null,
    };
  }
  if (input.location) {
    const coords = cleanCoords(input.location);
    const now = new Date();
    if (input.location.liveMinutes !== undefined && input.location.liveMinutes !== null) {
      const mins = Number(input.location.liveMinutes);
      if (!(LIVE_LOCATION_MINUTES as readonly number[]).includes(mins)) throw badRequest("Share live location for 15 minutes, 1 hour or 8 hours.");
      return { kind: "LIVE_LOCATION", body: "", ...coords, locationAt: now, liveUntil: new Date(now.getTime() + mins * 60_000) };
    }
    return { kind: "LOCATION", body: "", ...coords, locationAt: now };
  }
  return { kind: "TEXT", body: cleanBody(input.body) };
}

/** Sends to any chat `user` belongs to. */
export async function sendToChat(user: SessionUser, target: string, input: SendInput): Promise<ChatMessageDTO> {
  const threadId = await writableThread(user, target);
  return postTo(user, threadId, await messageData(input));
}

/** Sends a text message to a supervisor's group chat. */
export async function sendMessage(user: SessionUser, supervisorId: string, rawBody: unknown): Promise<ChatMessageDTO> {
  return sendToChat(user, `sup:${supervisorId}`, { body: rawBody });
}

/** Sends a personal text message to `otherId`. */
export async function sendDirectMessage(user: SessionUser, otherId: string, rawBody: unknown): Promise<ChatMessageDTO> {
  return sendToChat(user, `dm:${otherId}`, { body: rawBody });
}

/** Forwards a message (its text, file or location) to other chats. A live location is forwarded as its latest position. */
export async function forwardMessage(user: SessionUser, messageId: string, targets: unknown): Promise<number> {
  if (!Array.isArray(targets) || targets.length === 0 || targets.some((t) => typeof t !== "string"))
    throw badRequest("Choose at least one chat.");
  if (targets.length > 10) throw badRequest("Forward to at most 10 chats at a time.");
  const msg = await messageFor(user, messageId);
  if (msg.deletedAt) throw badRequest("A deleted message cannot be forwarded.");
  const threadIds = [];
  for (const t of new Set(targets as string[])) threadIds.push(await writableThread(user, t));
  const live = msg.kind === "LIVE_LOCATION";
  const data: MessageData = {
    kind: live ? "LOCATION" : msg.kind,
    forwarded: true,
    body: msg.body,
    fileKey: msg.fileKey,
    fileName: msg.fileName,
    fileType: msg.fileType,
    fileSize: msg.fileSize,
    durationSec: msg.durationSec,
    lat: msg.lat,
    lng: msg.lng,
    accuracy: msg.accuracy,
    locationAt: msg.locationAt,
  };
  for (const id of threadIds) await postTo(user, id, data);
  return threadIds.length;
}

/** The sender's browser reports a new position while sharing live location. */
export async function updateLiveLocation(user: SessionUser, messageId: string, coords: { lat: unknown; lng: unknown; accuracy?: unknown }) {
  const msg = await messageFor(user, messageId);
  if (msg.senderId !== user.id || msg.kind !== "LIVE_LOCATION") throw forbidden("Only the person sharing can update this location.");
  const c = cleanCoords(coords);
  const now = new Date();
  const { count } = await prisma.chatMessage.updateMany({
    where: { id: msg.id, deletedAt: null, liveUntil: { gt: now } },
    data: { ...c, locationAt: now },
  });
  if (count === 0) throw new AppError(409, "Live location sharing has ended.");
}

export async function stopLiveLocation(user: SessionUser, messageId: string) {
  const msg = await messageFor(user, messageId);
  if (msg.senderId !== user.id || msg.kind !== "LIVE_LOCATION") throw forbidden("Only the person sharing can stop it.");
  const now = new Date();
  await prisma.chatMessage.updateMany({ where: { id: msg.id, liveUntil: { gt: now } }, data: { liveUntil: now } });
}

/** A file the user may download: the message must be in one of their chats. */
export async function chatFileFor(user: SessionUser, messageId: string) {
  const msg = await messageFor(user, messageId);
  if (msg.deletedAt || !msg.fileKey) throw notFound("File not found.");
  return { key: msg.fileKey, name: msg.fileName ?? "file", type: msg.fileType ?? "application/octet-stream", kind: msg.kind };
}

/** Sender only, within one minute of sending, and not after it was deleted. */
export async function editMessage(user: SessionUser, messageId: string, rawBody: unknown): Promise<ChatMessageDTO> {
  const msg = await messageFor(user, messageId);
  if (msg.senderId !== user.id) throw forbidden("You can only edit your own messages.");
  if (msg.deletedAt) throw badRequest("A deleted message cannot be edited.");
  if (msg.kind === "LOCATION" || msg.kind === "LIVE_LOCATION" || msg.kind === "VOICE") throw badRequest("This message cannot be edited.");
  const body = cleanBody(rawBody);
  const now = new Date();
  const { count } = await prisma.chatMessage.updateMany({
    where: { id: msg.id, deletedAt: null, createdAt: { gt: new Date(now.getTime() - CHAT_EDIT_WINDOW_MS) } },
    data: { body, editedAt: now },
  });
  if (count === 0) throw forbidden("Messages can only be edited within 1 minute of sending.");
  const updated = await prisma.chatMessage.findUniqueOrThrow({ where: { id: msg.id }, include: rowInclude });
  return toDTO(updated, user, now.getTime());
}

/** "Delete for me": any message in the chat, at any time; nobody else is affected. */
export async function deleteForMe(user: SessionUser, messageId: string): Promise<void> {
  const msg = await messageFor(user, messageId);
  await prisma.chatMessageHide.upsert({
    where: { messageId_userId: { messageId: msg.id, userId: user.id } },
    update: {},
    create: { messageId: msg.id, userId: user.id },
  });
}

/** "Delete for everyone": own messages only, within 60 hours. The text is wiped and any pin removed. */
export async function deleteForEveryone(user: SessionUser, messageId: string): Promise<void> {
  const msg = await messageFor(user, messageId);
  if (msg.senderId !== user.id) throw forbidden("You can only delete your own messages for everyone.");
  if (msg.deletedAt) return;
  const now = new Date();
  const { count } = await prisma.chatMessage.updateMany({
    where: { id: msg.id, deletedAt: null, createdAt: { gt: new Date(now.getTime() - CHAT_DELETE_FOR_EVERYONE_MS) } },
    data: {
      body: "",
      deletedAt: now,
      pinnedAt: null,
      pinnedUntil: null,
      pinnedById: null,
      fileKey: null,
      fileName: null,
      fileType: null,
      fileSize: null,
      lat: null,
      lng: null,
      accuracy: null,
      liveUntil: null,
    },
  });
  if (count === 0) throw forbidden("It is too late to delete this message for everyone. You can still delete it for yourself.");
}

export async function pinMessage(user: SessionUser, messageId: string, duration: unknown): Promise<void> {
  if (typeof duration !== "string" || !(duration in CHAT_PIN_DURATIONS)) throw badRequest("Choose 24 hours, 7 days or 30 days.");
  const msg = await messageFor(user, messageId);
  if (msg.deletedAt) throw badRequest("A deleted message cannot be pinned.");
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await tx.chatMessage.update({
      where: { id: msg.id },
      data: {
        pinnedAt: now,
        pinnedUntil: new Date(now.getTime() + CHAT_PIN_DURATIONS[duration as PinDuration]),
        pinnedById: user.id,
      },
    });
    // Like WhatsApp: at most 3 pins; a new one replaces the oldest.
    const live = await tx.chatMessage.findMany({
      where: { threadId: msg.threadId, deletedAt: null, pinnedUntil: { gt: now } },
      orderBy: { pinnedAt: "desc" },
      select: { id: true },
    });
    const extra = live.slice(CHAT_MAX_PINS).map((m) => m.id);
    if (extra.length)
      await tx.chatMessage.updateMany({
        where: { id: { in: extra } },
        data: { pinnedAt: null, pinnedUntil: null, pinnedById: null },
      });
  });
}

export async function unpinMessage(user: SessionUser, messageId: string): Promise<void> {
  const msg = await messageFor(user, messageId);
  await prisma.chatMessage.update({
    where: { id: msg.id },
    data: { pinnedAt: null, pinnedUntil: null, pinnedById: null },
  });
}

/** Messages from other people that arrived after the user last opened the chat (deleted or hidden ones excluded). */
async function unreadIn(threadId: string, userId: string, lastReadAt: Date | null): Promise<number> {
  return prisma.chatMessage.count({
    where: {
      threadId,
      senderId: { not: userId },
      deletedAt: null,
      hiddenFor: { none: { userId } },
      ...(lastReadAt ? { createdAt: { gt: lastReadAt } } : {}),
    },
  });
}

async function lastVisible(threadId: string, user: SessionUser) {
  const last = await prisma.chatMessage.findFirst({
    where: { threadId, hiddenFor: { none: { userId: user.id } } },
    orderBy: { createdAt: "desc" },
    select: { body: true, deletedAt: true, senderRole: true, senderId: true, createdAt: true, kind: true, fileName: true },
  });
  if (!last) return { lastMessage: null, lastMessageAt: null, lastMessageTime: null };
  return {
    text: last.deletedAt ? "This message was deleted" : previewText(last),
    mine: last.senderId === user.id,
    role: last.senderRole,
    lastMessageAt: last.createdAt.toISOString(),
    lastMessageTime: formatKarachi(last.createdAt),
  };
}

function previewText(m: { kind: ChatMessageKind; body: string; fileName: string | null }): string {
  switch (m.kind) {
    case "IMAGE":
      return `📷 ${m.body || "Photo"}`;
    case "FILE":
      return `📄 ${m.body || m.fileName || "Document"}`;
    case "VOICE":
      return "🎤 Voice message";
    case "LOCATION":
      return "📍 Location";
    case "LIVE_LOCATION":
      return "📍 Live location";
    default:
      return m.body;
  }
}

const byRecent = <T extends { lastMessageAt: string | null; name: string }>(a: T, b: T) =>
  (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? "") || a.name.localeCompare(b.name);

/** Management: every supervisor's group chat, most recent first, with unread counts. */
export async function listChats(user: SessionUser): Promise<ChatListItem[]> {
  if (!inSupervisorGroups(user.role)) {
    if (isManagementTeam(user.role)) return [];
    throw forbidden();
  }
  const sups = await prisma.user.findMany({
    where: { role: "SITE_SUPERVISOR", OR: [{ isActive: true }, { chatThread: { isNot: null } }] },
    select: {
      id: true,
      name: true,
      isActive: true,
      site: { select: { name: true } },
      chatThread: { select: { id: true, reads: { where: { userId: user.id }, select: { lastReadAt: true } } } },
    },
  });
  const items = await Promise.all(
    sups.map(async (s): Promise<ChatListItem> => {
      const t = s.chatThread;
      const last = t ? await lastVisible(t.id, user) : null;
      return {
        target: `sup:${s.id}`,
        href: `/chat?with=${s.id}`,
        initials: initialsOf(s.name),
        supervisorId: s.id,
        name: s.name,
        site: s.site?.name ?? null,
        active: s.isActive,
        lastMessage: last && "text" in last ? `${last.mine ? "You" : roleLabel(last.role!)}: ${last.text}` : null,
        lastMessageAt: last?.lastMessageAt ?? null,
        lastMessageTime: last?.lastMessageTime ?? null,
        unread: t ? await unreadIn(t.id, user.id, t.reads[0]?.lastReadAt ?? null) : 0,
      };
    }),
  );
  return items.sort(byRecent);
}

/** Supervisor: a summary of their own group chat for the chat list. */
export async function ownGroupSummary(user: SessionUser): Promise<ChatListItem | null> {
  if (isManagementTeam(user.role)) return null;
  const t = await prisma.chatThread.findUnique({
    where: { supervisorId: user.id },
    select: { id: true, reads: { where: { userId: user.id }, select: { lastReadAt: true } } },
  });
  const last = t ? await lastVisible(t.id, user) : null;
  return {
    target: `sup:${user.id}`,
    href: "/chat",
    initials: "CM",
    supervisorId: user.id,
    name: "Management group",
    site: "You, Admin, Senior Manager, GM and HR",
    active: true,
    lastMessage: last && "text" in last ? `${last.mine ? "You" : roleLabel(last.role!)}: ${last.text}` : null,
    lastMessageAt: last?.lastMessageAt ?? null,
    lastMessageTime: last?.lastMessageTime ?? null,
    unread: t ? await unreadIn(t.id, user.id, t.reads[0]?.lastReadAt ?? null) : 0,
  };
}

/** The shared groups `user` belongs to, for the chat list. */
export async function sharedGroups(user: SessionUser): Promise<ChatListItem[]> {
  return Promise.all(
    groupsFor(user.role).map(async (key): Promise<ChatListItem> => {
      const g = CHAT_GROUPS[key];
      const t = await prisma.chatThread.findUnique({
        where: { groupKey: key },
        select: { id: true, reads: { where: { userId: user.id }, select: { lastReadAt: true } } },
      });
      const last = t ? await lastVisible(t.id, user) : null;
      return {
        target: `group:${key}`,
        href: `/chat?group=${key}`,
        initials: g.initials,
        supervisorId: key,
        name: g.title,
        site: g.subtitle.replace(/^Group · /, ""),
        active: true,
        lastMessage: last && "text" in last ? `${last.mine ? "You" : roleLabel(last.role!)}: ${last.text}` : null,
        lastMessageAt: last?.lastMessageAt ?? null,
        lastMessageTime: last?.lastMessageTime ?? null,
        unread: t ? await unreadIn(t.id, user.id, t.reads[0]?.lastReadAt ?? null) : 0,
      };
    }),
  );
}

/**
 * Everyone `user` can chat with personally, with the last message and unread count.
 * Deactivated people only appear when there is already a conversation with them.
 */
export async function listDirectChats(user: SessionUser): Promise<DirectListItem[]> {
  const people = (
    await prisma.user.findMany({
      where: { id: { not: user.id } },
      select: { id: true, name: true, role: true, isActive: true, site: { select: { name: true } } },
    })
  ).filter((p) => canChatDirectly(user.role, p.role));
  const threads = await prisma.chatThread.findMany({
    where: { OR: [{ userAId: user.id }, { userBId: user.id }] },
    select: { id: true, directKey: true, reads: { where: { userId: user.id }, select: { lastReadAt: true } } },
  });
  const byKey = new Map(threads.map((t) => [t.directKey, t]));
  const items = await Promise.all(
    people.map(async (p): Promise<DirectListItem | null> => {
      const t = byKey.get(directKeyFor(user.id, p.id));
      if (!p.isActive && !t) return null;
      const last = t ? await lastVisible(t.id, user) : null;
      return {
        userId: p.id,
        name: p.name,
        role: roleLabel(p.role),
        site: p.site?.name ?? null,
        active: p.isActive,
        lastMessage: last && "text" in last ? `${last.mine ? "You: " : ""}${last.text}` : null,
        lastMessageAt: last?.lastMessageAt ?? null,
        lastMessageTime: last?.lastMessageTime ?? null,
        unread: t ? await unreadIn(t.id, user.id, t.reads[0]?.lastReadAt ?? null) : 0,
      };
    }),
  );
  return items.filter((i): i is DirectListItem => i !== null).sort(byRecent);
}

/** Total unread chat messages (group + personal) for the sidebar badge. */
export async function chatUnreadCount(user: SessionUser): Promise<number> {
  const threads = await prisma.chatThread.findMany({
    where: threadsOf(user),
    select: { id: true, reads: { where: { userId: user.id }, select: { lastReadAt: true } } },
  });
  const counts = await Promise.all(threads.map((t) => unreadIn(t.id, user.id, t.reads[0]?.lastReadAt ?? null)));
  return counts.reduce((a, b) => a + b, 0);
}
