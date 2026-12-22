import { requireUser } from "@/lib/session";
import { isManagementTeam } from "@/lib/constants";
import {
  getChat,
  getDirectChat,
  getGroupChat,
  listChats,
  listDirectChats,
  ownGroupSummary,
  sharedGroups,
  type ChatThreadView,
} from "@/lib/chat";
import { AppError } from "@/lib/errors";
import ChatRoom from "./ChatRoom";
import ChatList from "./ChatList";

type SP = Promise<{ with?: string; dm?: string; group?: string; tab?: string; list?: string }>;

/**
 * Groups: two shared groups ("Sites & Management", "Management Team"), and each supervisor's own group with management.
 * Personal: one-to-one chats only the two people can see (never supervisor ↔ supervisor or supervisor ↔ Director).
 *   /chat?group=<KEY>  a shared group   /chat?with=<supervisorId>  a supervisor's group   /chat?dm=<userId>  a personal chat
 */
export default async function ChatPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const mgmt = isManagementTeam(user.role);
  const sp = await searchParams;

  let view: ChatThreadView | null = null;
  try {
    if (sp.dm) view = await getDirectChat(user, sp.dm);
    else if (sp.group) view = await getGroupChat(user, sp.group);
    else if (sp.with && mgmt) view = await getChat(user, sp.with);
    // A supervisor lands in their group chat, unless they asked for the list (phones).
    else if (!mgmt && !sp.list && sp.tab !== "personal") view = await getChat(user, user.id);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
  }

  // After opening the chat, so its unread count is already cleared in the list.
  const [shared, groups, own, direct] = await Promise.all([
    sharedGroups(user),
    mgmt ? listChats(user) : Promise.resolve([]),
    ownGroupSummary(user),
    listDirectChats(user),
  ]);
  const tab = view ? (view.kind === "direct" ? "personal" : "groups") : sp.tab === "personal" ? "personal" : "groups";
  const selected = view?.target ?? null;

  return (
    <div className={`chat-page${view ? " has-room" : ""}`}>
      <ChatList
        initialGroups={[...shared, ...(own ? [own] : groups)]}
        initialDirect={direct}
        selected={selected}
        initialTab={tab}
        isManagement={mgmt}
      />
      {view ? (
        <ChatRoom key={view.apiPath} initial={view} backHref={`/chat?list=1&tab=${tab}`} />
      ) : (
        <div className="chat-room chat-placeholder">
          <div className="chat-empty">
            {user.role === "DIRECTOR"
              ? "Choose a chat. Groups: Management Team. Personal: one-to-one chats with Admin, Senior Manager, GM and HR."
              : mgmt
              ? "Choose a chat. Groups: the shared groups and each supervisor's chat with management. Personal: one-to-one chats only you and the other person can see."
              : "Choose a chat. Groups: Sites & Management and your own group with management. Personal chats are seen only by you and that person."}
          </div>
        </div>
      )}
    </div>
  );
}
