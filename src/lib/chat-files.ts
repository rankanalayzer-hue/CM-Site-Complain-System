import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { badRequest } from "./errors";

/**
 * Chat attachments (photos, documents, voice messages) are kept on the server's disk,
 * outside the public folder. They are only served through /api/chat/files/<messageId>,
 * which checks that the reader belongs to the chat.
 */
export const CHAT_MAX_FILE_BYTES = 16 * 1024 * 1024;

/**
 * CHAT_FILES_DIR, else storage/chat-files. Hostinger runs each deploy from its own folder,
 * <domain>/hbuilds/versions/<id>/nodejs, and deletes old ones: there, files go to <domain>/chat-files.
 */
export function chatFilesDir(cwd = process.cwd(), configured = process.env.CHAT_FILES_DIR): string {
  if (configured) return path.resolve(configured);
  const host = cwd.replace(/\\/g, "/").match(/^(.*\/domains\/[^/]+)\/hbuilds\//);
  return host ? path.join(host[1]!, "chat-files") : path.resolve(cwd, "storage", "chat-files");
}
const dir = () => chatFilesDir();

/** Safe to show inside the page (everything else is downloaded). */
export const INLINE_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const IMAGE_TYPES = [...INLINE_IMAGE_TYPES, "image/heic", "image/heif"];
export const AUDIO_TYPES = ["audio/webm", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/aac", "audio/wav", "audio/x-wav"];
const DOC_TYPES: Record<string, string> = {
  "application/pdf": ".pdf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "application/zip": ".zip",
  "application/x-zip-compressed": ".zip",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
};

export type FileKind = "IMAGE" | "FILE" | "VOICE";

/** The kind of message a file makes, or a 400 if the type is not allowed. */
export function kindForFile(type: string, asVoice: boolean): FileKind {
  const base = type.split(";")[0]!.trim().toLowerCase();
  if (asVoice && (AUDIO_TYPES.includes(base) || base === "video/webm")) return "VOICE";
  if (IMAGE_TYPES.includes(base)) return "IMAGE";
  if (AUDIO_TYPES.includes(base) || base in DOC_TYPES) return "FILE";
  throw badRequest("This type of file cannot be sent. Send photos, PDF, Word, Excel, PowerPoint, text, ZIP, audio or video files.");
}

export function cleanFileName(name: string): string {
  const base = name.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f"<>|:*?]/g, "").trim();
  return (base || "file").slice(0, 120);
}

export async function saveChatFile(data: Buffer): Promise<string> {
  if (data.length === 0) throw badRequest("The file is empty.");
  if (data.length > CHAT_MAX_FILE_BYTES) throw badRequest("Files can be at most 16 MB.");
  const key = randomBytes(18).toString("hex");
  await mkdir(dir(), { recursive: true });
  await writeFile(path.join(dir(), key), data);
  return key;
}

export async function readChatFile(key: string): Promise<Buffer> {
  if (!/^[a-f0-9]{36}$/.test(key)) throw badRequest("Bad file.");
  return readFile(path.join(dir(), key));
}
