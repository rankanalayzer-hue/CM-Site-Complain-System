import { redirect } from "next/navigation";
import { getCurrentUser, homePathFor } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await getCurrentUser();
  redirect(user ? homePathFor(user) : "/login");
}
