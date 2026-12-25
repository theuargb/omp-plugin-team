// Card checklists: who ticks what, what a move asks of them, and that an unticked card waits for the owner.
import { describe, expect, test } from "bun:test";
import { cardText } from "../src/extension/card-text.ts";
import { Hub } from "../src/hub/hub.ts";
import { planChecklist, planCreate, planMove, planUpdate } from "../src/workflow/engine.ts";
import { card, fixtureRoot, starterConfig } from "./helpers.ts";

const config = starterConfig();
const as = (role: string, instance = 1) => ({ role, instance });
const OWNER = as("owner", 0);
const started = () => {
  const filed = planCreate(config, as("director"), { title: "t", status: "open", checklist: ["one", "two"] }, "T-0001");
  return planMove(config, as("implementer"), filed, "in-progress", "taking it");
};
const ticks = (c: { checklist?: { id: number; todo: boolean; done: boolean }[] }) => c.checklist?.map((i) => [i.id, i.todo, i.done]);

describe("checklist rules", () => {
  test("plan items are ticked; what an agent adds after the start waits for the owner", () => {
    const later = planChecklist(config, as("implementer"), started(), { add: ["three"] });
    expect(ticks(later)).toEqual([[1, true, false], [2, true, false], [3, false, false]]);
    expect(() => planChecklist(config, as("implementer"), later, { done: [3] })).toThrow("team: item 3 is not marked [to implement]; the owner decides");
    expect(() => planChecklist(config, as("implementer"), later, { todo: [3] })).toThrow("team: only the owner changes what is to implement");
    expect(ticks(planChecklist(config, OWNER, later, { todo: [3], remove: [2] }))).toEqual([[1, true, false], [3, true, false]]);
  });

  test("unknown ids and empty changes are refused", () => {
    expect(() => planChecklist(config, as("implementer"), started(), { done: [9] })).toThrow("team: T-0001 has no checklist item 9");
    expect(() => planChecklist(config, as("implementer"), started(), {})).toThrow("team: nothing to change on the checklist");
  });

  test("a handoff needs every ticked item done; an unticked one does not hold it", () => {
    const later = planChecklist(config, as("implementer"), started(), { add: ["extra"], done: [1] });
    expect(() => planMove(config, as("implementer"), later, "handed-off", "x")).toThrow("team: T-0001 still has items [to implement]: 2. Finish them or end the turn");
    const done = planChecklist(config, as("implementer"), later, { done: [2] });
    const handed = planMove(config, as("implementer"), done, "handed-off", "x");
    const found = planChecklist(config, as("review"), handed, { add: ["fix a.ts:1"] });
    expect(found.checklist?.at(-1)).toMatchObject({ todo: true, by: "review" });
    expect(planMove(config, as("review"), found, "changes", "1 finding").status).toBe("changes");
    expect(() => planMove(config, as("review"), found, "fixed", "sha")).toThrow("still has items [to implement]: 4");
  });

  test("taking a card needs a plan with something ticked", () => {
    const bare = card("T-0001", "open");
    expect(() => planMove(config, as("implementer"), bare, "in-progress", "x")).toThrow(/add your plan first/);
    const declined = planChecklist(config, OWNER, { ...bare, checklist: [{ id: 1, text: "a", todo: true, done: false, by: "director" }] }, { untodo: [1] });
    expect(() => planMove(config, as("implementer"), declined, "in-progress", "x")).toThrow("team: nothing on T-0001 is marked [to implement]; the owner decides");
  });

  test("proposals are filed with unticked items, also when someone else adds to them", () => {
    expect(() => planCreate(config, as("business"), { title: "t", status: "open" }, "BF-0001")).toThrow(/list the proposed changes/);
    const filed = planCreate(config, as("business"), { title: "t", status: "open", checklist: ["a", "b"] }, "BF-0001");
    expect(ticks(planChecklist(config, as("implementer"), filed, { add: ["c"] }))).toEqual([[1, false, false], [2, false, false], [3, false, false]]);
  });

  test("once started, the filer no longer edits the scope fields", () => {
    const bf = { ...card("BF-0001", "in-progress"), startedAt: "2026-12-01T10:00:00Z" };
    expect(() => planUpdate(config, as("business"), bf, { acceptance: "more" })).toThrow("team: BF-0001 is being built; add a checklist item, the owner decides");
    expect(planUpdate(config, as("business"), bf, { lastChecked: "now" }).lastChecked).toBe("now");
    expect(planUpdate(config, OWNER, bf, { acceptance: "more" }).acceptance).toBe("more");
  });
});

describe("checklist in the hub", () => {
  test("a proposal wakes nobody until the owner ticks an item", async () => {
    const hub = new Hub(fixtureRoot(), { persist: false });
    await hub.route();
    const register = (role: string) => hub.register({ sessionId: `${role}-s`, pid: process.pid, role });
    const impl = register("implementer");
    const bf = await hub.createCard(hub.actorOf(register("business").key), { title: "t", status: "open", checklist: ["a", "b"] });
    expect(hub.inbox.all()).toEqual([]);
    expect((await hub.queue(impl.key)).cards).toEqual([]);
    expect((await hub.board()).cards[0]).toMatchObject({ ownerWaits: true, blockedBy: ["owner"], next: "implementer" });

    await hub.checklistCard(OWNER, bf.id, { todo: [1] });
    expect(hub.inbox.all().map((i) => [i.to.role, i.kind])).toEqual([["implementer", "wake"]]);
    expect(hub.inbox.all()[0]!.content).toContain("(ticked by the owner)");
    expect((await hub.board()).cards[0]).toMatchObject({ ownerWaits: true, blockedBy: [] }); // item 2 is undecided
  });

  test("the builder hears of the owner's ticks on a card in work", async () => {
    const hub = new Hub(fixtureRoot([{ ...card("T-0001", "open"), checklist: [{ id: 1, text: "a", todo: true, done: false, by: "director" }] }]), { persist: false });
    await hub.route();
    const impl = hub.register({ sessionId: "s2", pid: process.pid, role: "implementer", preferredInstance: 2 });
    await hub.moveCard(hub.actorOf(impl.key), { id: "T-0001", to: "in-progress", note: "x" });
    await hub.checklistCard(hub.actorOf(impl.key), "T-0001", { add: ["b"] });
    expect(hub.inbox.all()).toEqual([]);
    await hub.checklistCard(OWNER, "T-0001", { todo: [2], untodo: [1] });
    expect(hub.inbox.all()).toHaveLength(1);
    expect(hub.inbox.all()[0]).toMatchObject({ to: { role: "implementer", instance: 2 }, kind: "ping" });
    expect(hub.inbox.all()[0]!.content).toBe(
      '[cards] T-0001: the owner unticked item 1 "a": don\'t build it.\n[cards] T-0001: the owner ticked item 2 "b" to implement.',
    );
  });
});

test("team_card_get text: item states, last 3 comments in full, older ones shortened", () => {
  const long = "x".repeat(200);
  const comments = Array.from({ length: 5 }, (_, i) => ({ by: "qa", at: `t${i}`, text: `${i}${long}`, to: [] }));
  const item = (id: number, todo: boolean, done: boolean, owner?: true) => ({ id, text: `i${id}`, todo, done, by: "qa", ...(owner && { owner }) });
  const full = { ...card("T-0001", "open"), problem: "p", comments, checklist: [item(1, true, false), item(2, true, true), item(3, false, false), item(4, false, false, true)] };
  const text = cardText(full, false);
  expect(text).toContain("1 [to implement] i1\n2 [done] i2\n3 [waits for owner] i3\n4 [not to build] i4");
  expect(text).toContain("problem: p");
  expect(text.split("\n").filter((l) => l.endsWith("…"))).toHaveLength(2);
  expect(cardText(full, true)).not.toContain("…");
});
