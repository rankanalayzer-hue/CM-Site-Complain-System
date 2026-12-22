import { json, withUser } from "@/lib/http";
import { pushConfig } from "@/lib/push/config";

// The VAPID public key is public by design; the private key never leaves the server.
export const GET = withUser(async (_req, user) => {
  const cfg = pushConfig();
  const enabled = cfg.enabled;
  return json({ enabled, publicKey: enabled ? cfg.publicKey : null });
});
