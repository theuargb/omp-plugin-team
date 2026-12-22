// Pause (the turn ends, deliveries wait, the process stays) and play (every state a slot can be in).
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HttpError } from "../src/hub/errors.ts";
import { Hub, OWNER_ACTOR } from "../src/hub/hub.ts";
import { fixtureRoot } from "./helpers.ts";

function setup(persist = false) {
  const root = fixtureRoot();
  const file = join(root, ".agents", "team.jsonc");
  writeFileSync(file, readFileSync(file, "utf8").replace('"review": { "tag"', '"review": { "whenStopped": "start", "tag"'));
  const starts: string[] = [];
  const make = () => {
    const hub = new Hub(root, { persist, isAlive: () => true });
    hub.startSession = async (role, opts = {}) => {
      starts.push(`${role}#${opts.instance}`);
      return { detail: "started" };
    };
    return hub;
  };
  const hub = make();
  return { hub, make, starts };
}
const texts = async (hub: Hub, key: string) => (await hub.poll(key, 0)).deliveries.map((d) => d.content.split("\n")[0]);
const CONTINUE = expect.stringContaining("The owner resumed you");
const crew = async (hub: Hub, label: string) => (await hub.board()).crew.find((c) => c.label === label);

describe("pause", () => {
  test("ends the turn once and withholds deliveries until play", async () => {
    const { hub } = setup();
    const { key } = hub.register({ sessionId: "q", pid: 1, role: "qa" });
    hub.setBusy(key, true);
    hub.pause("qa", 1);
    expect((await hub.poll(key, 0)).control).toBe("interrupt");
    hub.setBusy(key, false);
    hub.send(OWNER_ACTOR, { to: ["qa"], text: "hello" });
    expect(await hub.poll(key, 0)).toMatchObject({ deliveries: [] });
    expect((await hub.poll(key, 0)).control).toBeUndefined();
    expect((await crew(hub, "qa"))?.paused).toBeString();
    await hub.play("qa", 1);
    expect(await texts(hub, key)).toEqual(["[team] owner → qa: hello", CONTINUE]);
    expect((await crew(hub, "qa"))?.paused).toBeUndefined();
  });

  test("a waiting poll of a playing session gets the continue at once", async () => {
    const { hub } = setup();
    const { key } = hub.register({ sessionId: "q", pid: 1, role: "qa" });
    hub.pause("qa", 1);
    await hub.poll(key, 0);
    const waiting = hub.poll(key, 5000);
    await hub.play("qa", 1);
    expect((await waiting).deliveries).toHaveLength(1);
  });

  test("role-wide items go to another instance, wait when all are paused, and are not handed out twice", async () => {
    const { hub } = setup();
    const one = hub.register({ sessionId: "i1", pid: 1, role: "implementer" });
    const two = hub.register({ sessionId: "i2", pid: 2, role: "implementer" });
    hub.send(OWNER_ACTOR, { to: ["implementer"], text: "handed" });
    expect(await texts(hub, one.key)).toEqual(["[team] owner → implementer: handed"]);
    hub.pause("implementer", 1);
    // Already in the first session's hands: not given to the second.
    expect(await texts(hub, two.key)).toEqual([]);
    hub.send(OWNER_ACTOR, { to: ["implementer"], text: "fresh" });
    expect(await texts(hub, two.key)).toEqual(["[team] owner → implementer: fresh"]);
    hub.ack(two.key, hub.inbox.all().filter((i) => i.content.includes("fresh")).map((i) => i.id));
    hub.pause("implementer", 2);
    expect(hub.send(OWNER_ACTOR, { to: ["implementer"], text: "later" })).toMatchObject({ status: "queued", detail: expect.stringContaining("paused") });
    await hub.play("implementer", 2);
    await hub.poll(two.key, 0); // the interrupt of the pause
    expect(await texts(hub, two.key)).toEqual(["[team] owner → implementer: later", CONTINUE]);
  });

  test("an item assigned to a session but not handed over moves on when that session is paused", async () => {
    const { hub } = setup();
    hub.register({ sessionId: "i1", pid: 1, role: "implementer" });
    const two = hub.register({ sessionId: "i2", pid: 2, role: "implementer" });
    hub.send(OWNER_ACTOR, { to: ["implementer"], text: "x" });
    expect(await texts(hub, two.key)).toEqual([]);
    hub.pause("implementer", 1);
    expect(await texts(hub, two.key)).toEqual(["[team] owner → implementer: x"]);
  });

  test("no wake starts a paused slot; the pause outlives the hub", async () => {
    const { hub, make, starts } = setup(true);
    hub.pause("review", 1);
    const next = make();
    next.send(OWNER_ACTOR, { to: ["review"], text: "hi" });
    expect(starts).toEqual([]);
    expect((await crew(next, "review"))?.paused).toBeString();
    await next.play("review", 1);
    expect(starts).toEqual(["review#1"]);
    expect((await crew(make(), "review"))?.paused).toBeUndefined();
  });
});

describe("play", () => {
  test("a working session is interrupted, then told to continue; a second play adds nothing", async () => {
    const { hub } = setup();
    const { key } = hub.register({ sessionId: "q", pid: 1, role: "qa" });
    hub.setBusy(key, true);
    await hub.play("qa", 1);
    await hub.play("qa", 1);
    const first = await hub.poll(key, 0);
    expect(first).toMatchObject({ control: "interrupt", deliveries: [] });
    expect(await texts(hub, key)).toEqual([CONTINUE]);
  });

  test("an idle or errored session just continues", async () => {
    const { hub } = setup();
    const { key } = hub.register({ sessionId: "q", pid: 1, role: "qa" });
    hub.setProblem(key, { kind: "error", text: "429" });
    expect(hub.who().sessions[0]?.problem).toEqual({ kind: "error", text: "429" });
    await hub.play("qa", 1);
    const poll = await hub.poll(key, 0);
    expect(poll.control).toBeUndefined();
    expect(poll.deliveries).toHaveLength(1);
  });

  test("an unanswered question comes first; unknown slots are refused", async () => {
    const { hub } = setup();
    const { key } = hub.register({ sessionId: "q", pid: 1, role: "qa" });
    void hub.waitAsk(key, "a1", '<form><label>Which?<input name="x"></label></form>', new AbortController().signal);
    expect(await hub.play("qa", 1).catch((e: HttpError) => e.status)).toBe(409);
    expect(await hub.play("nobody", 1).catch((e: HttpError) => e.status)).toBe(404);
    expect(await hub.play("qa", 9).catch((e: HttpError) => e.status)).toBe(400);
    expect(hub.inbox.all()).toEqual([]);
  });

  test("play all reaches paused, errored and stopped slots and leaves a healthy turn alone", async () => {
    const { hub, starts } = setup();
    const busy = hub.register({ sessionId: "i1", pid: 1, role: "implementer" });
    const failed = hub.register({ sessionId: "i2", pid: 2, role: "implementer" });
    hub.setBusy(busy.key, true);
    hub.setProblem(failed.key, { kind: "error", text: "429" });
    await hub.playAll();
    expect(await hub.poll(busy.key, 0)).toMatchObject({ deliveries: [] });
    expect((await hub.poll(busy.key, 0)).control).toBeUndefined();
    expect(await texts(hub, failed.key)).toEqual([CONTINUE]);
    expect(starts).toContain("implementer#3");
    expect(starts).not.toContain("implementer#1");
  });
});
