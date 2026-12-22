// The team chat: messages (logged once, whoever they go to) merged with what the agents said in their sessions.
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatItem } from "../src/hub/chat.ts";
import { HttpError } from "../src/hub/errors.ts";
import { Hub, OWNER_ACTOR } from "../src/hub/hub.ts";
import { card, fixtureRoot } from "./helpers.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const says = (id: string, second: number, text: string, pad = 0) =>
  JSON.stringify({ type: "message", id, timestamp: new Date(T0 + second * 1000).toISOString(), message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } }) +
  "\n" +
  (pad ? JSON.stringify({ type: "custom", data: "x".repeat(pad) }) + "\n" : "");

function setup(persist = false, cards: Record<string, unknown>[] = []) {
  const root = fixtureRoot(cards);
  const files = new Map<string, string>();
  const hub = () => new Hub(root, { persist, isAlive: () => true, locateSession: async (id) => files.get(id) });
  const session = (id: string, text: string) => {
    mkdirSync(join(root, "sessions"), { recursive: true });
    files.set(id, join(root, "sessions", `${id}.jsonl`));
    writeFileSync(files.get(id)!, text);
  };
  return { root, files, hub, session };
}
const textOf = (i: ChatItem) => (i.kind === "turn" ? i.turn.text : i.text);
const status = (fn: () => unknown) => {
  try {
    fn();
    return 200;
  } catch (error) {
    return (error as HttpError).status;
  }
};

describe("chat feed", () => {
  test("pages back through every session without gaps, repeats or disorder", async () => {
    const { hub: make, session } = setup();
    const hub = make();
    // One long, busy history and one short, old one: the old one must not be read past what a page needs, nor lost.
    session("a", Array.from({ length: 60 }, (_, i) => says(`a${i}`, 1000 + i * 10, `a${i}`, 100_000)).join(""));
    session("b", Array.from({ length: 20 }, (_, i) => says(`b${i}`, 5 + i * 60, `b${i}`)).join(""));
    hub.register({ sessionId: "a", pid: 1, role: "review" });
    hub.register({ sessionId: "b", pid: 2, role: "qa" });
    const seen: ChatItem[] = [];
    let before: number | undefined;
    do {
      const page = await hub.chat.page({ limit: 7, before });
      expect(page.failed).toEqual([]);
      seen.unshift(...page.items);
      before = page.before;
    } while (before !== undefined);
    expect(seen).toHaveLength(80);
    expect(new Set(seen.map((i) => i.id)).size).toBe(80);
    expect(seen.map((i) => i.at)).toEqual(seen.map((i) => i.at).sort());
    expect(seen.find((i) => i.id === "b0")).toMatchObject({ kind: "turn", from: "qa" });
  });

  test("items of the same moment stay on one page", async () => {
    const { hub: make, session } = setup();
    const hub = make();
    session("a", says("a1", 1, "one") + says("a2", 2, "two"));
    session("b", says("b2", 2, "other two"));
    hub.register({ sessionId: "a", pid: 1, role: "review" });
    hub.register({ sessionId: "b", pid: 2, role: "qa" });
    const page = await hub.chat.page({ limit: 1 });
    expect(page.items.map((i) => i.id).sort()).toEqual(["a2", "b2"]);
    expect((await hub.chat.page({ limit: 1, before: page.before })).items.map((i) => i.id)).toEqual(["a1"]);
  });

  test("since returns only what is new; a fresh session keeps the slot's old history", async () => {
    const { hub: make, session } = setup();
    const hub = make();
    session("a", says("a1", 1, "old"));
    session("b", says("b1", 50, "new"));
    const { key } = hub.register({ sessionId: "a", pid: 1, role: "review" });
    hub.unregister(key);
    hub.register({ sessionId: "b", pid: 1, role: "review" });
    expect((await hub.chat.page({ limit: 10 })).items.map(textOf)).toEqual(["old", "new"]);
    expect((await hub.chat.page({ limit: 10, since: T0 + 40_000 })).items.map(textOf)).toEqual(["new"]);
  });

  test("an unreadable session is reported and the others still show", async () => {
    const { root, files, hub: make, session } = setup();
    const hub = make();
    session("a", says("a1", 1, "fine"));
    files.set("b", root); // a directory: opens, but cannot be read
    hub.register({ sessionId: "a", pid: 1, role: "review" });
    hub.register({ sessionId: "b", pid: 2, role: "qa" });
    hub.register({ sessionId: "unwritten", pid: 3, role: "director" });
    const page = await hub.chat.page({ limit: 10 });
    expect(page.items.map(textOf)).toEqual(["fine"]);
    expect(page.failed.map((f) => f.label)).toEqual(["qa"]);
  });
});

describe("sending", () => {
  test("one message to several is one chat entry and one delivery each; repeats of a recipient count once", async () => {
    const { hub: make } = setup();
    const hub = make();
    hub.register({ sessionId: "r", pid: 1, role: "review" });
    const out = hub.send(OWNER_ACTOR, { to: ["review", "implementer#2", "review"], text: "look\nhere", card: "T-0001" });
    expect(out.status).toBe("queued");
    expect(out.detail).toMatch(/^delivered to review; no live implementer#2 session/);
    const { items } = await hub.chat.page({ limit: 10 });
    expect(items).toMatchObject([{ kind: "message", from: "owner", to: ["review", "implementer#2"], text: "look\nhere", card: "T-0001" }]);
    expect(hub.inbox.all().map((i) => i.id)).toEqual((items[0] as Extract<ChatItem, { kind: "message" }>).items.map((i) => i.id));
  });

  test("a wrong recipient sends nothing to anyone", async () => {
    const { hub: make } = setup();
    const hub = make();
    expect(status(() => hub.send(OWNER_ACTOR, { to: ["review", "nobody"], text: "x" }))).toBe(400);
    expect(status(() => hub.send(OWNER_ACTOR, { to: [], text: "x" }))).toBe(400);
    expect(status(() => hub.send(OWNER_ACTOR, { to: ["owner"], text: "x" }))).toBe(400);
    expect(hub.inbox.all()).toEqual([]);
    expect((await hub.chat.page({ limit: 10 })).items).toEqual([]);
  });

  test("an agent reaches the owner by message and by card comment: chat entry and notice, nothing in an inbox", async () => {
    const { hub: make } = setup(false, [card("T-0001", "open")]);
    const hub = make();
    const actor = hub.actorOf(hub.register({ sessionId: "r", pid: 1, role: "review" }).key);
    expect(hub.send(actor, { to: ["owner"], text: "ship it?" }).status).toBe("delivered");
    await hub.commentCard(actor, "T-0001", "which\ncolour?", ["owner"]);
    expect((await hub.chat.page({ limit: 10 })).items).toMatchObject([
      { from: "review", to: ["owner"], text: "ship it?" },
      { from: "review", to: ["owner"], text: "which\ncolour?", card: "T-0001" },
    ]);
    expect(hub.notifier.recent().map((n) => n.kind)).toEqual(["owner-ping", "owner-ping"]);
    expect(hub.inbox.all()).toEqual([]);
  });

  test("the first start takes over the messages kept in the inbox, once; later ones survive a restart", async () => {
    const { root, hub: make } = setup(true);
    const state = join(root, ".team");
    mkdirSync(state, { recursive: true });
    const old = {
      id: "m1",
      at: "2026-12-01T09:00:00Z",
      to: { role: "review" },
      kind: "message",
      card: "T-0001",
      from: "implementer#1",
      content: '[team] implementer#1 → review: REVIEW: two\nlines (card T-0001)\nReply with team_send to "implementer#1" only when…',
    };
    writeFileSync(join(state, "inbox.jsonl"), JSON.stringify(old) + "\n" + JSON.stringify({ ...old, id: "w1", kind: "wake" }) + "\n");
    make().send(OWNER_ACTOR, { to: ["review"], text: "later" });
    expect((await make().chat.page({ limit: 10 })).items).toMatchObject([
      { id: "m1", from: "implementer#1", to: ["review"], text: "REVIEW: two\nlines", card: "T-0001" },
      { from: "owner", text: "later" },
    ]);
    expect(readFileSync(join(state, "chat.jsonl"), "utf8").trim().split("\n")).toHaveLength(2);
  });
});
