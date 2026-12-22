import { json, withUser } from "@/lib/http";
import { getGroupChat, sendToChat } from "@/lib/chat";
import { readSendInput } from "@/lib/chat-input";

/** Shared group chats: ALL_STAFF ("Sites & Management") and MANAGEMENT ("Management Team"). */
export const GET = withUser<{ key: string }>(async (_req, user, { key }) => json(await getGroupChat(user, key)));

export const POST = withUser<{ key: string }>(async (req, user, { key }) =>
  json({ ok: true, message: await sendToChat(user, `group:${key}`, await readSendInput(req)) }, 201),
);
