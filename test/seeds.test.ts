// Seeds and one context per card: seed rebuilds, forked launches, and the hub handing a seeded role its cards.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.ts";
import { type SeedBuild, Seeds } from "../src/hub/seeds.ts";
import { card, fixtureRoot, PLAN, starterConfig } from "./helpers.ts";

const OWNER = { role: "owner", instance: 0 };
const save = async (b: SeedBuild) => void writeFileSync(join(b.dir, `t_${b.sessionId}.jsonl`), "{}\n");

describe("seeds", () => {
  function setup() {
    const root = fixtureRoot();
    writeFileSync(join(root, "seed.md"), "summarize");
    writeFileSync(join(root, "a.md"), "a");
    const builds: SeedBuild[] = [];
    const seeds = () => new Seeds(root, join(root, ".team"), async (b) => { builds.push(b); await Bun.sleep(5); await save(b); });
    const role = { ...starterConfig().roles.get("implementer")!, seed: { prompt: "seed.md", files: ["a.md"] } };
    return { root, builds, seeds, role };
  }

  test("parallel calls share one build; it survives a hub restart", async () => {
    const { builds, seeds, role } = setup();
    const one = seeds();
    const [a, b] = await Promise.all([one.get(role, "m1"), one.get(role, "m1")]);
    expect(a).toBe(b);
    expect(await seeds().get(role, "m1")).toBe(a);
    expect(builds).toHaveLength(1);
    expect(builds[0]).toMatchObject({ files: ["a.md"], prompt: "summarize" });
  });

  test("another model, file or prompt rebuilds once and drops the old session", async () => {
    const { root, builds, seeds, role } = setup();
    const s = seeds();
    const first = await s.get(role, "m1");
    const second = await s.get(role, "m2");
    expect(existsSync(first)).toBe(false);
    writeFileSync(join(root, "a.md"), "changed");
    const third = await s.get(role, "m2");
    writeFileSync(join(root, "seed.md"), "changed");
    const fourth = await s.get(role, "m2");
    expect(await s.get(role, "m2")).toBe(fourth);
    expect(new Set([first, second, third, fourth]).size).toBe(4);
    expect(builds).toHaveLength(4);
  });
});

function makeHub(cards: Record<string, unknown>[], opts: { limit?: number; reconnectMs?: number; runSeed?: (b: SeedBuild) => Promise<void> } = {}) {
  const root = fixtureRoot(cards);
  const file = join(root, ".agents", "team.jsonc");
  const seed = `"seed": { "prompt": "seed.md", "files": ["seed.md"] }, "cards": ${opts.limit ?? 1}, "whenStopped": "start", "worktree": false, "tag"`;
  writeFileSync(file, readFileSync(file, "utf8").replace(/"implementer": \{ "tag"(.*?)"worktree": true, /, `"implementer": { ${seed}$1`));
  writeFileSync(join(root, "seed.md"), "summarize");
  const alive = new Set<number>([process.pid]);
  const hub = new Hub(root, { persist: false, reconnectMs: opts.reconnectMs ?? 0, isAlive: (pid) => alive.has(pid), runSeed: opts.runSeed ?? save, stopGraceMs: 50, kill: (pid) => void alive.delete(pid) });
  const starts: number[] = [];
  hub.startSession = async (_role, o = {}) => (starts.push(o.instance!), { detail: "started" });
  let pids = 900_000_000;
  const register = (instance: number, sessionId = `s-${Math.random()}`) => {
    const pid = pids++;
    alive.add(pid);
    const { key } = hub.register({ sessionId, pid, role: "implementer", preferredInstance: instance });
    /** Takes and acks what waits; the wake-ups' card ids. */
    const take = () => {
      const session = hub.sessions.get(key);
      const items = hub.inbox.take(session);
      hub.inbox.ack(session, items.map((i) => i.id));
      return items.map((i) => i.card);
    };
    return { key, pid, actor: hub.actorOf(key), take, session: hub.sessions.get(key) };
  };
  const move = (actor: { role: string; instance: number }, id: string, to: string) => hub.moveCard(actor, { id, to, note: "x" });
  return { hub, root, starts, alive, register, move };
}
const ready = (id: string, extra: Record<string, unknown> = {}) => card(id, "open", { checklist: PLAN, ...extra });

describe("one context per card", () => {
  test("a fresh context gets one card, changes first, and the next one only in a new context", async () => {
    const { hub, starts, alive, register, move } = makeHub([ready("T-0001", { severity: "1" }), card("T-0002", "changes", { severity: "3", checklist: PLAN })]);
    await hub.route();
    expect(starts).toEqual([1]);
    const a = register(1);
    await hub.route();
    expect(a.take()).toEqual(["T-0002"]);
    await hub.route();
    expect(a.take()).toEqual([]); // still on it
    await move(a.actor, "T-0002", "in-progress");
    expect(a.session.stopAt).toBeUndefined();
    expect(a.take()).toEqual([]);
    await expect(move(a.actor, "T-0001", "in-progress")).rejects.toThrow("team: implementer#1 already holds T-0002; finish one first");
    await hub.checklistCard(a.actor, "T-0002", { done: [1] });
    await move(a.actor, "T-0002", "handed-off");
    await expect(move(a.actor, "T-0001", "in-progress")).rejects.toThrow("team: end the turn; the hub gives you this card in a new context");
    expect(a.session.stopAt).toBeDefined();
    expect(hub.inbox.all().filter((i) => i.to.role === "implementer")).toEqual([]);

    alive.delete(a.pid);
    await Bun.sleep(150);
    expect(starts).toEqual([1, 1]);
    const b = register(1);
    await hub.route();
    expect(b.take()).toEqual(["T-0001"]);
    expect(starts).toEqual([1, 1]);
  });

  test("its own card sent back goes to the same context", async () => {
    const { hub, register, move } = makeHub([ready("T-0001")]);
    await hub.route();
    const a = register(1);
    await hub.route();
    expect(a.take()).toEqual(["T-0001"]);
    await move(a.actor, "T-0001", "in-progress");
    await hub.checklistCard(a.actor, "T-0001", { done: [1] });
    await move(a.actor, "T-0001", "handed-off");
    await hub.checklistCard({ role: "review", instance: 1 }, "T-0001", { add: ["fix"] });
    await move({ role: "review", instance: 1 }, "T-0001", "changes");
    expect(a.take()).toEqual(["T-0001"]);
    expect(a.session.stopAt).toBeUndefined();
  });

  test("two contexts never get the same card, busy and paused ones none", async () => {
    const { hub, register } = makeHub([ready("T-0001"), ready("T-0002")]);
    const [a, b, c] = [register(1), register(2), register(3)];
    hub.setBusy(a.key, true);
    hub.pause("implementer", 2);
    await hub.route();
    expect([a.take(), c.take()]).toEqual([[], ["T-0001"]]);
    hub.setBusy(a.key, false);
    await hub.route();
    expect([a.take(), b.take()]).toEqual([["T-0002"], []]);
    await expect(hub.moveCard(b.actor, { id: "T-0001", to: "in-progress", note: "x" })).rejects.toThrow("team: T-0001 was handed to implementer#3");
  });

  test("cards: 2 lets one context hold two cards, not three", async () => {
    const { hub, register, move } = makeHub([ready("T-0001"), ready("T-0002"), ready("T-0003")], { limit: 2 });
    const a = register(1);
    await hub.route();
    await move(a.actor, "T-0001", "in-progress");
    await move(a.actor, "T-0002", "in-progress");
    await expect(move(a.actor, "T-0003", "in-progress")).rejects.toThrow("already holds T-0001, T-0002; finish one first");
  });

  test("a handed card left waiting for 30 idle minutes frees the slot and the card", async () => {
    const { hub, register } = makeHub([ready("T-0001")]);
    const a = register(1);
    await hub.route();
    expect(a.take()).toEqual(["T-0001"]);
    const b = register(2);
    await hub.route();
    expect(b.take()).toEqual([]);
    a.session.idleSince = Date.now() - 31 * 60_000;
    await hub.route();
    expect(b.take()).toEqual(["T-0001"]);
  });

  test("a card the owner unticked after the hand-out is handed again once he ticks it", async () => {
    const { hub, register } = makeHub([ready("T-0001")]);
    const a = register(1);
    await hub.route();
    expect(a.take()).toEqual(["T-0001"]);
    await hub.checklistCard(OWNER, "T-0001", { untodo: [1] });
    expect(a.take()).toEqual([]);
    await hub.checklistCard(OWNER, "T-0001", { todo: [1] });
    expect(a.take()).toEqual(["T-0001"]);
  });

  test("a long session from before seeds is not resumed once it holds nothing; one with a card in work is", async () => {
    const { hub } = makeHub([card("T-0001", "in-progress", { by: "implementer", actors: { implementer: 2 }, checklist: PLAN })]);
    const old = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    for (const n of [1, 2]) hub.roster.set("implementer", n, old(n), hub.root);
    await hub.route();
    expect(hub.launchPlan("implementer", { instance: 1 })).toMatchObject({ resumed: false });
    expect(hub.launchPlan("implementer", { instance: 2 })).toMatchObject({ resumed: true, sessionId: old(2) });
    expect(await hub.seed("implementer")).toEndWith(".jsonl");
    expect(await hub.seed("review")).toBeUndefined();
  });

  test("a seed that fails to build leaves a plain start and tells the owner", async () => {
    const { hub } = makeHub([], { runSeed: async () => { throw new Error("no credit"); } });
    expect(await hub.seed("implementer")).toBeUndefined();
    expect(hub.notifier.recent()[0]).toMatchObject({ title: expect.stringContaining("could not build the seed for implementer"), text: expect.stringContaining("no credit") });
  });

  test("a session the owner stopped stays closed until another card comes", async () => {
    const { hub, starts, alive, register } = makeHub([ready("T-0001")]);
    const a = register(1);
    await hub.route();
    expect(a.take()).toEqual(["T-0001"]);
    hub.controlSession("implementer", 1, "stop");
    alive.delete(a.pid);
    hub.unregister(a.key);
    await hub.route();
    expect(starts).toEqual([]);
    await hub.createCard({ role: "director", instance: 1 }, { title: "t", status: "open", checklist: ["x"] });
    await hub.route();
    expect(starts).toEqual([1]);
  });

  test("a hub just started opens no session while the live ones reconnect", async () => {
    const { hub, starts } = makeHub([ready("T-0001")], { reconnectMs: 80 });
    await hub.route();
    expect(starts).toEqual([]);
    await Bun.sleep(100);
    await hub.route();
    expect(starts).toEqual([1]);
  });

  test("play continues a card in work, but not a slot between cards", async () => {
    const { hub, register, move } = makeHub([ready("T-0001")]);
    const a = register(1);
    hub.pause("implementer", 1);
    await hub.play("implementer", 1);
    expect(hub.inbox.all()).toEqual([]);
    await hub.route();
    a.take();
    await move(a.actor, "T-0001", "in-progress");
    hub.pause("implementer", 1);
    await hub.play("implementer", 1);
    expect(hub.inbox.all()[0]?.content).toContain("Continue where you stopped");
  });
});
