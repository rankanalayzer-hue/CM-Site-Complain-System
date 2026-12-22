import { json, withUser } from "@/lib/http";
import { isManagementTeam } from "@/lib/constants";
import { listChats, listDirectChats, ownGroupSummary, sharedGroups } from "@/lib/chat";

/**
 * shared: the shared groups the user belongs to.
 * chats: management only, every supervisor's group chat. own: a supervisor's own group chat.
 * direct: the user's personal chats (everyone they may message).
 */
export const GET = withUser(async (_req, user) => {
  const mgmt = isManagementTeam(user.role);
  const [shared, chats, own, direct] = await Promise.all([
    sharedGroups(user),
    mgmt ? listChats(user) : Promise.resolve([]),
    ownGroupSummary(user),
    listDirectChats(user),
  ]);
  return json({ shared, chats, own, direct });
});
