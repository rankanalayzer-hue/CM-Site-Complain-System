import { json, withUser } from "@/lib/http";
import { getChat, sendToChat } from "@/lib/chat";
import { readSendInput } from "@/lib/chat-input";

export const GET = withUser<{ supervisorId: string }>(async (_req, user, { supervisorId }) =>
  json(await getChat(user, supervisorId)),
);

export const POST = withUser<{ supervisorId: string }>(async (req, user, { supervisorId }) =>
  json({ ok: true, message: await sendToChat(user, `sup:${supervisorId}`, await readSendInput(req)) }, 201),
);
