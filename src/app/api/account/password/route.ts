import { SESSION_COOKIE } from "@/lib/auth";
import { json, readJson, withUser } from "@/lib/http";
import { changeOwnPassword } from "@/lib/passwords";
import { homePathFor } from "@/lib/session";

export const POST = withUser(
  async (req, user) => {
    const body = await readJson(req);
    await changeOwnPassword(user, req.cookies.get(SESSION_COOKIE)?.value, body);
    return json({ ok: true, redirectTo: homePathFor({ ...user, mustChangePassword: false }) });
  },
  { allowPendingPasswordChange: true },
);
