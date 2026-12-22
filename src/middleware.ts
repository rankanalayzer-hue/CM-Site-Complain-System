import { NextResponse, type NextRequest } from "next/server";

// Cheap edge check only: is there a session cookie at all? Real validation
// (session lookup, active user, role, site scope) happens server-side in every
// page and API route. The requested path is passed along so sign-in can return
// the user to it (e.g. a complaint opened from a phone notification).
export function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname + req.nextUrl.search;
  if (!req.cookies.get("scms_session")) {
    // nextUrl carries the host the browser used (LAN address, domain), so the redirect stays on it.
    const login = req.nextUrl.clone();
    login.pathname = "/login";
    login.search = path === "/" ? "" : `?next=${encodeURIComponent(path)}`;
    return NextResponse.redirect(login, 307);
  }
  const headers = new Headers(req.headers);
  headers.set("x-scms-path", path);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Public: login, APIs (they authenticate themselves), static assets, PWA files.
  matcher: [
    "/((?!login|api|_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|icons/|brand/|offline.html|robots.txt).*)",
  ],
};
