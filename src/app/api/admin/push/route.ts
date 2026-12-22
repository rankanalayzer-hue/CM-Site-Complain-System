import { json, withUser } from "@/lib/http";
import { pushDiagnostics } from "@/lib/push/status";

export const GET = withUser(async () => json(await pushDiagnostics()), { roles: ["ADMIN"] });
