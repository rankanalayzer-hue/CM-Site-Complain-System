/** Only same-site relative paths are accepted as a post-login destination (no open redirects). */
export function safeNextPath(next: unknown): string | null {
  if (typeof next !== "string" || next.length > 500) return null;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return null;
  if (/[\u0000-\u001f]/.test(next)) return null;
  if (next.startsWith("/login") || next.startsWith("/api/")) return null;
  return next;
}
