import { json, withUser } from "@/lib/http";
import { getDirectChat, sendToChat } from "@/lib/chat";
import { readSendInput } from "@/lib/chat-input";

/** Personal chat between the signed-in user and :userId. Only those two people can read it. */
export const GET = withUser<{ userId: string }>(async (_req, user, { userId }) => json(await getDirectChat(user, userId)));

export const POST = withUser<{ userId: string }>(async (req, user, { userId }) =>
  json({ ok: true, message: await sendToChat(user, `dm:${userId}`, await readSendInput(req)) }, 201),
);
