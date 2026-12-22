import type { NextRequest } from "next/server";
import { badRequest } from "./errors";
import { CHAT_MAX_FILE_BYTES } from "./chat-files";
import { readJson } from "./http";
import type { SendInput } from "./chat";

/**
 * A chat send request: JSON { body } or { location: { lat, lng, accuracy, liveMinutes? } },
 * or multipart form data with "file" (+ "body" caption, "voice" = "1", "durationSec").
 */
export async function readSendInput(req: NextRequest): Promise<SendInput> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.startsWith("multipart/form-data")) {
    const body = await readJson(req);
    const loc = body.location;
    return {
      body: body.body,
      location: loc && typeof loc === "object" ? (loc as SendInput["location"]) : null,
    };
  }
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > CHAT_MAX_FILE_BYTES + 64 * 1024) throw badRequest("Files can be at most 16 MB.");
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw badRequest("Could not read the upload.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("Choose a file to send.");
  return {
    body: form.get("body") ?? "",
    file: {
      data: Buffer.from(await file.arrayBuffer()),
      name: file.name,
      type: file.type || "application/octet-stream",
      voice: form.get("voice") === "1",
      durationSec: form.get("durationSec"),
    },
  };
}
