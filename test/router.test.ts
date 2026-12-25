import { describe, expect, test } from "bun:test";
import { Hub } from "../src/hub/hub.ts";
import { card, fixtureRoot, PLAN } from "./helpers.ts";

/** In-process hub; `alive` decides which pids count as live sessions. */
function makeHub(cards: Record<string, unknown>[]) {
  const root = fixtureRoot(cards);
  return new Hub(root, { persist: false, isAlive: () => true });
}
const register = (hub: Hub, role: string, preferredInstance?: number) =>
  hub.register({ sessionId: `${role}-${preferredInstance ?? 1}-${Math.random()}`, pid: process.pid, role, preferredInstance });
const kinds = (hub: Hub) => hub.inbox.all().map((i) => ({ to: i.to, kind: i.kind }));

describe("router", () => {
  test("first tick is a silent baseline", async () => {
    const hub = makeHub([card("R-0001", "handed-off", { by: "implementer" })]);
    await hub.route();
    expect(hub.inbox.all()).toEqual([]);
  });

  test("hand-off by the implementer wakes review; a review-owned move by review wakes nobody", async () => {
    const hub = makeHub([card("T-0001", "in-progress", { by: "implementer" }), card("R-0002", "open", { by: "review" })]);
    await hub.route();
    const impl = register(hub, "implementer");
    await hub.moveCard(hub.actorOf(impl.key), { id: "T-0001", to: "handed-off", note: "REVIEW slug" });
    expect(kinds(hub)).toEqual([{ to: { role: "review", instance: undefined }, kind: "wake" }]);
    expect(hub.inbox.all()[0]!.content).toContain("[cards] These cards now wait on you (reports/cards):\n- T-0001 handed-off ← implementer");

    const review = register(hub, "review");
    hub.inbox.ack(hub.sessions.get(review.key), hub.inbox.take(hub.sessions.get(review.key)).map((i) => i.id));
    // review sends it back: wakes the implementer, not review
    await hub.moveCard(hub.actorOf(review.key), { id: "T-0001", to: "changes", note: "CHANGES slug" });
    expect(kinds(hub)).toEqual([{ to: { role: "implementer", instance: 1 }, kind: "wake" }]);
  });

  test("a comment to implementer#2 pings only instance 2", async () => {
    const hub = makeHub([card("T-0001", "open")]);
    await hub.route();
    const review = register(hub, "review");
    await hub.commentCard(hub.actorOf(review.key), "T-0001", "which file?", ["implementer#2"]);
    expect(kinds(hub)).toEqual([{ to: { role: "implementer", instance: 2 }, kind: "ping" }]);
    expect(hub.inbox.all()[0]!.content).toContain("T-0001 · card T-0001 — review");
  });

  test("changes go back to the implementer instance that handed off, or to the pool when it is gone", async () => {
    const hub = makeHub([card("T-0001", "handed-off", { by: "implementer", actors: { implementer: 2 } })]);
    await hub.route();
    const review = register(hub, "review");
    const impl2 = register(hub, "implementer", 2);
    await hub.moveCard(hub.actorOf(review.key), { id: "T-0001", to: "changes", note: "x" });
    expect(kinds(hub)).toEqual([{ to: { role: "implementer", instance: 2 }, kind: "wake" }]);

    hub.inbox.ack(hub.sessions.get(impl2.key), hub.inbox.take(hub.sessions.get(impl2.key)).map((i) => i.id));
    hub.unregister(impl2.key);
    await hub.moveCard({ role: "owner", instance: 0 }, { id: "T-0001", to: "handed-off", note: "owner" });
    const reviewSession = hub.sessions.get(review.key);
    hub.inbox.ack(reviewSession, hub.inbox.take(reviewSession).map((i) => i.id));
    await hub.moveCard(hub.actorOf(review.key), { id: "T-0001", to: "changes", note: "again" });
    expect(kinds(hub)).toEqual([{ to: { role: "implementer", instance: undefined }, kind: "wake" }]);
  });

  test("a pool item waits for the first instance that polls", async () => {
    const hub = makeHub([card("T-0001", "in-progress", { by: "implementer" })]);
    await hub.route();
    await hub.moveCard({ role: "owner", instance: 0 }, { id: "T-0001", to: "handed-off", note: "owner" });
    expect(hub.inbox.all()).toHaveLength(1);
    const review = register(hub, "review");
    const got = (await hub.poll(review.key, 10)).deliveries;
    expect(got).toHaveLength(1);
    expect(got[0]!.kind).toBe("wake");
  });

  test("a card waiting on a dependency wakes nobody until the dependency clears, then wakes its next owner", async () => {
    const hub = makeHub([card("T-0001", "open", { assignee: "implementer", checklist: PLAN })]);
    await hub.route();
    const director = register(hub, "director");
    const dependent = await hub.createCard(hub.actorOf(director.key), {
      title: "news pages",
      status: "open",
      assignee: "implementer",
      fields: { dependsOn: ["T-0001"] },
    });
    await hub.route();
    expect(hub.inbox.all()).toEqual([]);
    const impl = register(hub, "implementer");
    expect((await hub.queue(impl.key)).cards.map((c) => c.id)).toEqual(["T-0001"]);

    await hub.moveCard(hub.actorOf(impl.key), { id: "T-0001", to: "in-progress", note: "taking it" });
    await hub.checklistCard(hub.actorOf(impl.key), "T-0001", { done: [1] });
    await hub.moveCard(hub.actorOf(impl.key), { id: "T-0001", to: "handed-off", note: "REVIEW x" });
    hub.inbox.ack(hub.sessions.get(impl.key), hub.inbox.take(hub.sessions.get(impl.key)).map((i) => i.id));
    const review = register(hub, "review");
    hub.inbox.ack(hub.sessions.get(review.key), hub.inbox.take(hub.sessions.get(review.key)).map((i) => i.id));
    expect(hub.inbox.all()).toEqual([]);

    await hub.moveCard(hub.actorOf(review.key), { id: "T-0001", to: "fixed", note: "fixed in abc" });
    const wake = hub.inbox.all().find((i) => i.to.role === "implementer");
    expect(wake?.kind).toBe("wake");
    expect(wake?.content).toContain(`- ${dependent.id} open ← director`);
    expect(wake?.content).toContain("(dependency cleared: T-0001)");
    expect((await hub.queue(impl.key)).cards.map((c) => c.id)).toEqual([dependent.id]);
  });

  test("dependsOn must name existing other cards", async () => {
    const hub = makeHub([card("T-0001", "open")]);
    const director = register(hub, "director");
    const file = (dependsOn: unknown) =>
      hub.createCard(hub.actorOf(director.key), { title: "x", status: "open", fields: { dependsOn } });
    await expect(file(["T-0404"])).rejects.toThrow("dependsOn: no card T-0404");
    await expect(file("T-0001")).rejects.toThrow("dependsOn is a list of card ids");
    await expect(hub.updateCard(hub.actorOf(director.key), "T-0001", { dependsOn: ["T-0001"] })).rejects.toThrow("cannot depend on itself");
  });

  test("direct file edits are routed too (the safety net)", async () => {
    const hub = makeHub([card("T-0001", "in-progress", { by: "implementer" })]);
    await hub.route();
    await hub.tracker.write({ ...card("T-0001", "handed-off"), by: "implementer", at: "2026-12-02T00:00:00Z" }, "in-progress");
    await hub.route();
    expect(kinds(hub)).toEqual([{ to: { role: "review", instance: undefined }, kind: "wake" }]);
  });
});
