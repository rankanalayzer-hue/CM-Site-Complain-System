import { NextResponse } from "next/server";
import { withUser } from "@/lib/http";
import { chatFileFor } from "@/lib/chat";
import { AUDIO_TYPES, INLINE_IMAGE_TYPES, readChatFile } from "@/lib/chat-files";
import { notFound } from "@/lib/errors";

/** Streams a chat attachment to a member of that chat. Only photos and audio are shown inline. */
export const GET = withUser<{ id: string }>(async (req, user, { id }) => {
  const f = await chatFileFor(user, id);
  let data: Buffer;
  try {
    data = await readChatFile(f.key);
  } catch {
    throw notFound("File not found.");
  }
  const inline = INLINE_IMAGE_TYPES.includes(f.type) || AUDIO_TYPES.includes(f.type) || f.type === "video/webm";
  const download = req.nextUrl.searchParams.get("download") === "1";
  const name = encodeURIComponent(f.name);
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": inline ? f.type : "application/octet-stream",
      "Content-Length": String(data.length),
      "Content-Disposition": `${inline && !download ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
      "Cache-Control": "private, max-age=3600",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
});
