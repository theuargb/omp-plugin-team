// whenStopped: "start" on a role: a wake, message or ping with no live session to take it starts one (startSession
// stubbed); "queue" deliveries and roles without the option never do.
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.ts";
import { card, fixtureRoot } from "./helpers.ts";

const OWNER = { role: "owner", instance: 0 };

function makeHub(cards: Record<string, unknown>[] = [], fail = false) {
  const root = fixtureRoot(cards);
  const file = join(root, ".agents", "team.jsonc");
  let config = readFileSync(file, "utf8");
  for (const role of ["implementer", "review", "qa"]) config = config.replace(`"${role}": { "tag"`, `"${role}": { "whenStopped": "start", "tag"`);
  writeFileSync(file, config);
  const alive = new Set<number>([process.pid]);
  const hub = new Hub(root, { persist: false, isAlive: (pid) => alive.has(pid) });
  const starts: { role: string; instance?: number }[] = [];
  hub.startSession = async (role, opts = {}) => {
    starts.push({ role, instance: opts.instance });
    if (fail) throw new Error("team: starting sessions from the board needs tmux");
    return { detail: "started" };
  };
  const register = (role: string, instance?: number, pid = process.pid) =>
    hub.register({ sessionId: `${role}-${instance ?? 1}-${Math.random()}`, pid, role, preferredInstance: instance });
  return { hub, root, starts, alive, register };
}

describe("start on wake", () => {
  test("a card reaching a stopped role's status starts it once", async () => {
    const { hub, starts } = makeHub([card("T-0001", "in-progress", { by: "implementer" })]);
    await hub.route();
    await hub.moveCard(OWNER, { id: "T-0001", to: "handed-off", note: "done" });
    expect(starts).toEqual([{ role: "review", instance: 1 }]);
    expect(hub.inbox.all()).toHaveLength(1);
  });

  test("several wakes and messages in one tick start one session", async () => {
    const { hub, root, starts, register } = makeHub([card("T-0001", "open"), card("T-0002", "open"), card("T-0003", "open")]);
    await hub.route();
    mkdirSync(join(root, "reports", "cards", "handed-off"));
    for (const id of ["T-0001", "T-0002", "T-0003"]) {
      renameSync(join(root, "reports", "cards", "open", `${id}.json`), join(root, "reports", "cards", "handed-off", `${id}.json`));
    }
    await hub.route();
    const director = register("director");
    hub.send(hub.actorOf(director.key), { to: ["review"], text: "one" });
    hub.send(hub.actorOf(director.key), { to: ["review"], text: "two" });
    expect(hub.inbox.all().filter((i) => i.to.role === "review").length).toBeGreaterThanOrEqual(3);
    expect(starts).toEqual([{ role: "review", instance: 1 }]);
  });

  test("a live role is not started", async () => {
    const { hub, starts, register } = makeHub();
    register("review");
    const director = register("director");
    hub.send(hub.actorOf(director.key), { to: ["review"], text: "hi" });
    expect(starts).toEqual([]);
  });

  test('a "queue" delivery and a role without whenStopped start nothing', async () => {
    const { hub, starts, register } = makeHub([card("QA-0001", "handed-off", { by: "qa" })]);
    await hub.route();
    await hub.moveCard(OWNER, { id: "QA-0001", to: "fixed", note: "landed" });
    expect(hub.inbox.all().map((i) => [i.to.role, i.kind])).toEqual([["qa", "queue"]]);
    const review = register("review");
    hub.send(hub.actorOf(review.key), { to: ["director"], text: "hi" });
    expect(hub.inbox.all().some((i) => i.to.role === "director")).toBe(true);
    expect(starts).toEqual([]);
  });

  test("a ping to implementer#2 starts instance 2", async () => {
    const { hub, starts, register } = makeHub([card("T-0001", "open")]);
    await hub.route();
    const review = register("review");
    await hub.commentCard(hub.actorOf(review.key), "T-0001", "which file?", ["implementer#2"]);
    expect(starts).toEqual([{ role: "implementer", instance: 2 }]);
  });

  test("a failed start keeps the item, does not throw, and notifies; no retry on the next wake", async () => {
    const { hub, starts, register } = makeHub([], true);
    const director = register("director");
    hub.send(hub.actorOf(director.key), { to: ["review"], text: "hi" });
    await Bun.sleep(0);
    expect(hub.inbox.all().map((i) => i.to.role)).toEqual(["review"]);
    const notice = hub.notifier.recent()[0]!;
    expect(notice.kind).toBe("wake");
    expect(notice.title).toContain("could not start review");
    hub.send(hub.actorOf(director.key), { to: ["review"], text: "again" });
    expect(starts).toHaveLength(1);
  });

  test("a stopped session's pending items start it again once its omp has exited", async () => {
    const { hub, starts, alive, register } = makeHub();
    alive.add(999);
    const review = register("review", 1, 999);
    const director = register("director");
    hub.send(hub.actorOf(director.key), { to: ["review"], text: "hi" });
    hub.unregister(review.key);
    expect(starts).toEqual([]);
    alive.delete(999);
    await hub.tick();
    expect(starts).toEqual([{ role: "review", instance: 1 }]);
  });
});
