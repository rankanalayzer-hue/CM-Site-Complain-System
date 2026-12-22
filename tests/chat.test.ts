import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../src/lib/db";
import {
  chatUnreadCount,
  deleteForEveryone,
  deleteForMe,
  editMessage,
  getChat,
  listChats,
  pinMessage,
  sendMessage,
  unpinMessage,
} from "../src/lib/chat";
import { resetDb, users } from "./helpers";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const ago = (ms: number) => new Date(Date.now() - ms);

describe("chat privacy", () => {
  it("a supervisor's chat is shared by Admin, GM and HR but never shown to another supervisor", async () => {
    const u = await users();
    const m = await sendMessage(u.supZahoor, u.supZahoor.id, "Generator is down");
    await sendMessage(u.gm, u.supZahoor.id, "Team is on the way");
    await sendMessage(u.hr, u.supZahoor.id, "Noted");

    for (const mgmt of [u.admin, u.gm, u.hr]) {
      const view = await getChat(mgmt, u.supZahoor.id);
      expect(view.messages.map((x) => x.senderRole)).toEqual(["Site Supervisor", "GM", "HR"]);
    }
    const own = await getChat(u.supZahoor, u.supZahoor.id);
    expect(own.messages.map((x) => [x.senderRole, x.mine])).toEqual([
      ["Site Supervisor", true],
      ["GM", false],
      ["HR", false],
    ]);

    await expect(getChat(u.supFortress, u.supZahoor.id)).rejects.toMatchObject({ status: 403 });
    await expect(sendMessage(u.supFortress, u.supZahoor.id, "hi")).rejects.toMatchObject({ status: 403 });
    await expect(editMessage(u.supFortress, m.id, "x")).rejects.toMatchObject({ status: 404 });
    await expect(deleteForMe(u.supFortress, m.id)).rejects.toMatchObject({ status: 404 });
    await expect(pinMessage(u.supFortress, m.id, "7d")).rejects.toMatchObject({ status: 404 });
    await expect(listChats(u.supFortress)).rejects.toMatchObject({ status: 403 });
    expect((await getChat(u.supFortress, u.supFortress.id)).messages).toHaveLength(0);
    expect(await chatUnreadCount(u.supFortress)).toBe(0);
  });

  it("management sees a separate chat per supervisor, with unread counts", async () => {
    const u = await users();
    await sendMessage(u.supZahoor, u.supZahoor.id, "One");
    await sendMessage(u.supZahoor, u.supZahoor.id, "Two");
    await sendMessage(u.supFortress, u.supFortress.id, "Three");

    const list = await listChats(u.gm);
    const z = list.find((c) => c.supervisorId === u.supZahoor.id)!;
    const f = list.find((c) => c.supervisorId === u.supFortress.id)!;
    expect(z.unread).toBe(2);
    expect(z.lastMessage).toBe("Site Supervisor: Two");
    expect(f.unread).toBe(1);
    expect(await chatUnreadCount(u.gm)).toBe(3);

    await getChat(u.gm, u.supZahoor.id); // opening marks it read for GM only
    expect(await chatUnreadCount(u.gm)).toBe(1);
    expect(await chatUnreadCount(u.hr)).toBe(3);

    await sendMessage(u.hr, u.supZahoor.id, "Reply");
    expect(await chatUnreadCount(u.supZahoor)).toBe(1);
    expect(await chatUnreadCount(u.supFortress)).toBe(0);
  });

  it("a deactivated supervisor's chat is read-only", async () => {
    const u = await users();
    await sendMessage(u.supZahoor, u.supZahoor.id, "Before");
    await prisma.user.update({ where: { id: u.supZahoor.id }, data: { isActive: false } });
    expect((await getChat(u.gm, u.supZahoor.id)).supervisor!.active).toBe(false);
    await expect(sendMessage(u.gm, u.supZahoor.id, "After")).rejects.toMatchObject({ status: 409 });
  });

  it("rejects empty and too-long messages", async () => {
    const u = await users();
    await expect(sendMessage(u.gm, u.supZahoor.id, "   ")).rejects.toMatchObject({ status: 400 });
    await expect(sendMessage(u.gm, u.supZahoor.id, "x".repeat(2001))).rejects.toMatchObject({ status: 400 });
  });
});

describe("editing (one minute)", () => {
  it("the sender can edit within one minute; after that, never", async () => {
    const u = await users();
    const m = await sendMessage(u.supZahoor, u.supZahoor.id, "Pump brokn");
    expect(m.editableUntil).not.toBeNull();
    const edited = await editMessage(u.supZahoor, m.id, "Pump broken");
    expect(edited).toMatchObject({ body: "Pump broken", edited: true });

    await expect(editMessage(u.gm, m.id, "changed by GM")).rejects.toMatchObject({ status: 403 });

    await prisma.chatMessage.update({ where: { id: m.id }, data: { createdAt: ago(61_000) } });
    await expect(editMessage(u.supZahoor, m.id, "too late")).rejects.toMatchObject({ status: 403 });
    const view = await getChat(u.supZahoor, u.supZahoor.id);
    expect(view.messages[0]).toMatchObject({ body: "Pump broken", editableUntil: null });
  });
});

describe("deleting (WhatsApp rules)", () => {
  it("delete for me hides it only for me, for any message", async () => {
    const u = await users();
    const m = await sendMessage(u.gm, u.supZahoor.id, "Hello");
    await deleteForMe(u.supZahoor, m.id); // someone else's message
    expect((await getChat(u.supZahoor, u.supZahoor.id)).messages).toHaveLength(0);
    expect((await getChat(u.gm, u.supZahoor.id)).messages).toHaveLength(1);
    expect((await getChat(u.hr, u.supZahoor.id)).messages).toHaveLength(1);
  });

  it("delete for everyone: own messages only, within 60 hours; it leaves a placeholder and drops the pin", async () => {
    const u = await users();
    const m = await sendMessage(u.supZahoor, u.supZahoor.id, "Wrong site");
    await pinMessage(u.gm, m.id, "7d");
    await expect(deleteForEveryone(u.gm, m.id)).rejects.toMatchObject({ status: 403 });

    await deleteForEveryone(u.supZahoor, m.id);
    const gmView = await getChat(u.gm, u.supZahoor.id);
    expect(gmView.messages[0]).toMatchObject({ deleted: true, body: null, pinned: false });
    expect(gmView.pinned).toHaveLength(0);
    expect(await prisma.chatMessage.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ body: "" });
    await expect(editMessage(u.supZahoor, m.id, "x")).rejects.toMatchObject({ status: 400 });
    await expect(pinMessage(u.gm, m.id, "7d")).rejects.toMatchObject({ status: 400 });

    const old = await sendMessage(u.supZahoor, u.supZahoor.id, "Old");
    await prisma.chatMessage.update({ where: { id: old.id }, data: { createdAt: ago(61 * 3600 * 1000) } });
    await expect(deleteForEveryone(u.supZahoor, old.id)).rejects.toMatchObject({ status: 403 });
    await deleteForMe(u.supZahoor, old.id); // still allowed
  });
});

describe("pinning", () => {
  it("anyone in the chat can pin; at most 3, a new pin replaces the oldest; unpin and expiry work", async () => {
    const u = await users();
    const ids: string[] = [];
    for (const t of ["a", "b", "c", "d"]) ids.push((await sendMessage(u.supZahoor, u.supZahoor.id, t)).id);
    await pinMessage(u.supZahoor, ids[0]!, "24h");
    await new Promise((r) => setTimeout(r, 5));
    await pinMessage(u.gm, ids[1]!, "7d");
    await new Promise((r) => setTimeout(r, 5));
    await pinMessage(u.hr, ids[2]!, "30d");
    await new Promise((r) => setTimeout(r, 5));
    await pinMessage(u.admin, ids[3]!, "7d");

    let view = await getChat(u.supZahoor, u.supZahoor.id);
    expect(view.pinned.map((p) => p.body)).toEqual(["d", "c", "b"]);
    expect(view.pinned[0]!.pinnedBy).toBe(u.admin.name);

    await unpinMessage(u.supZahoor, ids[3]!);
    view = await getChat(u.gm, u.supZahoor.id);
    expect(view.pinned.map((p) => p.body)).toEqual(["c", "b"]);

    await prisma.chatMessage.update({ where: { id: ids[2]! }, data: { pinnedUntil: ago(1000) } });
    view = await getChat(u.gm, u.supZahoor.id);
    expect(view.pinned.map((p) => p.body)).toEqual(["b"]);
    await expect(pinMessage(u.gm, ids[0]!, "1y")).rejects.toMatchObject({ status: 400 });
  });
});

describe("personal chats", () => {
  it("only the two people can see a personal chat — not other management, not other supervisors", async () => {
    const u = await users();
    const { getDirectChat, sendDirectMessage, listDirectChats } = await import("../src/lib/chat");
    const m = await sendDirectMessage(u.supZahoor, u.gm.id, "Sir, a private matter");
    await sendDirectMessage(u.gm, u.supZahoor.id, "Tell me");

    const supView = await getDirectChat(u.supZahoor, u.gm.id);
    const gmView = await getDirectChat(u.gm, u.supZahoor.id);
    expect(supView.messages.map((x) => [x.senderRole, x.body])).toEqual([
      ["Site Supervisor", "Sir, a private matter"],
      ["GM", "Tell me"],
    ]);
    expect(gmView.messages).toHaveLength(2);
    expect(supView.kind).toBe("direct");

    // HR and Admin have their own (empty) personal chats with Zahoor; they never see GM's.
    expect((await getDirectChat(u.hr, u.supZahoor.id)).messages).toHaveLength(0);
    expect((await getDirectChat(u.admin, u.gm.id)).messages).toHaveLength(0);
    // Personal messages never show up in the group chat.
    expect((await getChat(u.hr, u.supZahoor.id)).messages).toHaveLength(0);
    // Outsiders cannot act on the message.
    for (const outsider of [u.hr, u.admin, u.supFortress]) {
      await expect(deleteForMe(outsider, m.id)).rejects.toMatchObject({ status: 404 });
      await expect(pinMessage(outsider, m.id, "24h")).rejects.toMatchObject({ status: 404 });
    }
    // Both participants can pin; delete/edit rules are the same as in groups.
    await pinMessage(u.gm, m.id, "24h");
    expect((await getDirectChat(u.supZahoor, u.gm.id)).pinned).toHaveLength(1);
    await expect(deleteForEveryone(u.gm, m.id)).rejects.toMatchObject({ status: 403 });
    await expect(editMessage(u.gm, m.id, "x")).rejects.toMatchObject({ status: 403 });
    expect((await editMessage(u.supZahoor, m.id, "Sir, a private matter (edited)")).edited).toBe(true);

    // Lists and unread counts.
    const gmList = await listDirectChats(u.gm);
    expect(gmList.find((c) => c.userId === u.supZahoor.id)?.lastMessage).toBe("You: Tell me");
    expect(await chatUnreadCount(u.supZahoor)).toBe(0); // already opened above
    await sendDirectMessage(u.admin, u.gm.id, "Meeting at 4");
    expect(await chatUnreadCount(u.gm)).toBe(1);
    expect(await chatUnreadCount(u.hr)).toBe(0);
  });

  it("allowed pairs: supervisor ↔ management and among management; never supervisor ↔ supervisor or self", async () => {
    const u = await users();
    const { getDirectChat, sendDirectMessage, listDirectChats } = await import("../src/lib/chat");
    for (const [a, b] of [
      [u.supZahoor, u.admin],
      [u.supZahoor, u.hr],
      [u.admin, u.gm],
      [u.gm, u.hr],
      [u.hr, u.supFortress],
    ] as const) {
      await sendDirectMessage(a, b.id, "hi");
    }
    await expect(sendDirectMessage(u.supZahoor, u.supFortress.id, "hi")).rejects.toMatchObject({ status: 403 });
    await expect(getDirectChat(u.supZahoor, u.supFortress.id)).rejects.toMatchObject({ status: 403 });
    await expect(sendDirectMessage(u.gm, u.gm.id, "me")).rejects.toMatchObject({ status: 400 });

    const supContacts = (await listDirectChats(u.supZahoor)).map((c) => c.role).sort();
    expect(supContacts).toEqual(["Admin", "GM", "HR", "QA", "Senior Manager"]);
    const gmContacts = await listDirectChats(u.gm);
    expect(gmContacts.some((c) => c.userId === u.supFortress.id)).toBe(true);
    expect(gmContacts.some((c) => c.userId === u.gm.id)).toBe(false);
  });

  it("a deactivated person's personal chat is read-only", async () => {
    const u = await users();
    const { getDirectChat, sendDirectMessage } = await import("../src/lib/chat");
    await sendDirectMessage(u.supZahoor, u.hr.id, "before");
    await prisma.user.update({ where: { id: u.supZahoor.id }, data: { isActive: false } });
    expect((await getDirectChat(u.hr, u.supZahoor.id)).readOnly).toBe(true);
    await expect(sendDirectMessage(u.hr, u.supZahoor.id, "after")).rejects.toMatchObject({ status: 409 });
  });
});

describe("shared groups, Director rules, attachments, locations and forwarding", () => {
  it("two shared groups with the right members; the Director is not in supervisor chats", async () => {
    const u = await users();
    const { getGroupChat, sendToChat, sharedGroups } = await import("../src/lib/chat");
    await sendToChat(u.supZahoor, "group:ALL_STAFF", { body: "Hello everyone" });
    for (const p of [u.supFortress, u.admin, u.sm, u.gm, u.hr])
      expect((await getGroupChat(p, "ALL_STAFF")).messages.map((m) => m.body)).toEqual(["Hello everyone"]);
    await expect(getGroupChat(u.director, "ALL_STAFF")).rejects.toMatchObject({ status: 403 });

    await sendToChat(u.director, "group:MANAGEMENT", { body: "Board meeting" });
    for (const p of [u.admin, u.sm, u.gm, u.hr]) expect((await getGroupChat(p, "MANAGEMENT")).messages).toHaveLength(1);
    await expect(getGroupChat(u.supZahoor, "MANAGEMENT")).rejects.toMatchObject({ status: 403 });
    await expect(sendToChat(u.supZahoor, "group:MANAGEMENT", { body: "x" })).rejects.toMatchObject({ status: 403 });

    expect((await sharedGroups(u.supZahoor)).map((g) => g.target)).toEqual(["group:ALL_STAFF"]);
    expect((await sharedGroups(u.director)).map((g) => g.target)).toEqual(["group:MANAGEMENT"]);
    expect((await sharedGroups(u.gm)).map((g) => g.target)).toEqual(["group:ALL_STAFF", "group:MANAGEMENT"]);
    await sendToChat(u.gm, "group:ALL_STAFF", { body: "Noted" });
    expect(await chatUnreadCount(u.supFortress)).toBe(1);
    expect(await chatUnreadCount(u.director)).toBe(0);

    await expect(getChat(u.director, u.supZahoor.id)).rejects.toMatchObject({ status: 403 });
    expect(await listChats(u.director)).toEqual([]);
  });

  it("only the management team (Admin, Senior Manager, GM, HR, QA) can message the Director personally", async () => {
    const u = await users();
    const { sendDirectMessage, listDirectChats, getDirectChat } = await import("../src/lib/chat");
    for (const p of [u.admin, u.sm, u.gm, u.hr]) await sendDirectMessage(p, u.director.id, "Sir");
    await expect(sendDirectMessage(u.supZahoor, u.director.id, "Sir")).rejects.toMatchObject({ status: 403 });
    await expect(sendDirectMessage(u.director, u.supZahoor.id, "Hi")).rejects.toMatchObject({ status: 403 });
    await expect(getDirectChat(u.director, u.supZahoor.id)).rejects.toMatchObject({ status: 403 });
    const dirContacts = (await listDirectChats(u.director)).map((c) => c.role).sort();
    expect(dirContacts).toEqual(["Admin", "GM", "HR", "QA", "Senior Manager"]);
    expect((await listDirectChats(u.supZahoor)).some((c) => c.userId === u.director.id)).toBe(false);
  });

  it("photos, documents and voice messages are stored and only chat members can fetch them", async () => {
    const os = await import("node:os");
    const path = await import("node:path");
    process.env.CHAT_FILES_DIR = path.join(os.tmpdir(), `icms-chat-test-${process.pid}`);
    const u = await users();
    const { sendToChat, chatFileFor, getDirectChat, deleteForEveryone: delAll } = await import("../src/lib/chat");
    const { readChatFile } = await import("../src/lib/chat-files");
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const photo = await sendToChat(u.supZahoor, `dm:${u.gm.id}`, { body: "Broken printer", file: { data: png, name: "p.png", type: "image/png" } });
    expect(photo).toMatchObject({ kind: "IMAGE", body: "Broken printer", file: { inline: true, name: "p.png", size: 8 } });
    const f = await chatFileFor(u.gm, photo.id);
    expect((await readChatFile(f.key)).equals(png)).toBe(true);
    await expect(chatFileFor(u.hr, photo.id)).rejects.toMatchObject({ status: 404 });

    const doc = await sendToChat(u.gm, `dm:${u.supZahoor.id}`, { file: { data: Buffer.from("%PDF-1.4"), name: "../report.pdf", type: "application/pdf" } });
    expect(doc).toMatchObject({ kind: "FILE", file: { inline: false, name: ".._report.pdf" } });
    const voice = await sendToChat(u.gm, `dm:${u.supZahoor.id}`, { file: { data: Buffer.from("abc"), name: "v.webm", type: "audio/webm;codecs=opus", voice: true, durationSec: "7" } });
    expect(voice).toMatchObject({ kind: "VOICE", file: { durationSec: 7, type: "audio/webm" } });
    await expect(sendToChat(u.gm, `dm:${u.supZahoor.id}`, { file: { data: Buffer.from("x"), name: "a.exe", type: "application/x-msdownload" } })).rejects.toMatchObject({ status: 400 });

    await delAll(u.gm, doc.id);
    await expect(chatFileFor(u.supZahoor, doc.id)).rejects.toMatchObject({ status: 404 });
    const view = await getDirectChat(u.supZahoor, u.gm.id);
    expect(view.messages.find((m) => m.id === doc.id)).toMatchObject({ deleted: true, file: null });
  });

  it("location and live location: only the sender updates it, and it stops", async () => {
    const u = await users();
    const { sendToChat, updateLiveLocation, stopLiveLocation, getGroupChat } = await import("../src/lib/chat");
    const loc = await sendToChat(u.supZahoor, "group:ALL_STAFF", { location: { lat: 31.52, lng: 74.35, accuracy: 12.4 } });
    expect(loc).toMatchObject({ kind: "LOCATION", location: { lat: 31.52, lng: 74.35, accuracy: 12, live: false } });
    await expect(sendToChat(u.supZahoor, "group:ALL_STAFF", { location: { lat: 100, lng: 0 } })).rejects.toMatchObject({ status: 400 });
    await expect(sendToChat(u.supZahoor, "group:ALL_STAFF", { location: { lat: 1, lng: 1, liveMinutes: 5 } })).rejects.toMatchObject({ status: 400 });

    const live = await sendToChat(u.supZahoor, "group:ALL_STAFF", { location: { lat: 31.5, lng: 74.3, liveMinutes: 15 } });
    expect(live.location?.live).toBe(true);
    await updateLiveLocation(u.supZahoor, live.id, { lat: 31.6, lng: 74.4 });
    await expect(updateLiveLocation(u.gm, live.id, { lat: 1, lng: 1 })).rejects.toMatchObject({ status: 403 });
    let seen = (await getGroupChat(u.gm, "ALL_STAFF")).messages.find((m) => m.id === live.id)!;
    expect(seen.location).toMatchObject({ lat: 31.6, lng: 74.4, live: true });
    await expect(editMessage(u.supZahoor, live.id, "x")).rejects.toMatchObject({ status: 400 });
    await stopLiveLocation(u.supZahoor, live.id);
    seen = (await getGroupChat(u.gm, "ALL_STAFF")).messages.find((m) => m.id === live.id)!;
    expect(seen.location?.live).toBe(false);
    await expect(updateLiveLocation(u.supZahoor, live.id, { lat: 1, lng: 1 })).rejects.toMatchObject({ status: 409 });
  });

  it("forwards a message to chats the sender may write to", async () => {
    const u = await users();
    const { sendToChat, forwardMessage, getGroupChat, getDirectChat } = await import("../src/lib/chat");
    const m = await sendToChat(u.supZahoor, `dm:${u.gm.id}`, { body: "Gate is broken" });
    expect(await forwardMessage(u.gm, m.id, ["group:MANAGEMENT", `dm:${u.director.id}`])).toBe(2);
    expect((await getGroupChat(u.director, "MANAGEMENT")).messages[0]).toMatchObject({ body: "Gate is broken", forwarded: true, senderName: u.gm.name });
    expect((await getDirectChat(u.director, u.gm.id)).messages[0]).toMatchObject({ forwarded: true });
    // A supervisor cannot forward into chats they are not in.
    await expect(forwardMessage(u.supZahoor, m.id, ["group:MANAGEMENT"])).rejects.toMatchObject({ status: 403 });
    await expect(forwardMessage(u.supZahoor, m.id, [`dm:${u.director.id}`])).rejects.toMatchObject({ status: 403 });
    await expect(forwardMessage(u.hr, m.id, ["group:ALL_STAFF"])).rejects.toMatchObject({ status: 404 });
    await expect(forwardMessage(u.gm, m.id, [])).rejects.toMatchObject({ status: 400 });
  });
});
