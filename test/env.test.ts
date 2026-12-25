import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config/load.ts";
import type { CompiledConfig } from "../src/config/schema.ts";
import { envLine } from "../src/env/format.ts";
import { type EnvDeps, Environments } from "../src/env/manager.ts";
import type { EnvActor, EnvOp } from "../src/env/types.ts";
import { acquire, readLocks, specsFor } from "../src/locks/locks.ts";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function makeConfig(environments: Record<string, unknown>): CompiledConfig {
  return parseConfig(
    JSON.stringify({
      version: 1,
      tracker: { kind: "fs", dir: "reports/cards" },
      roles: {
        qa: { tag: "QA", emoji: "q" },
        implementer: { tag: "IM", emoji: "i", maxInstances: 2, worktree: true },
        review: { tag: "RV", emoji: "r", worktree: true },
      },
      prefixes: {},
      statuses: [{ id: "open" }],
      transitions: [],
      create: [],
      nextOwner: [],
      resources: { heavy: { capacity: 1, scope: "root" } },
      environments,
    }),
  );
}

const actor = (role: string, instance = 1, checkout = "main"): EnvActor => ({ role, instance, label: role, checkout });
const OWNER: EnvActor = { role: "owner", instance: 0, label: "owner", checkout: "main" };
const QA = actor("qa");
const IMPL = actor("implementer", 1, "implementer#1");

let tmp: string;
let main: string;
let wt: string;
let envs: Environments[];
let delivered: { to: { role: string; instance: number }; content: string }[];

function make(config: CompiledConfig, dir = join(tmp, "state"), extra: Partial<EnvDeps> = {}): Environments {
  const deps: EnvDeps = {
    root: main,
    config: () => config,
    deliver: (to, content) => delivered.push({ to, content }),
    notify: () => {},
    changed: () => {},
    isAlive: alive,
    live: () => true,
    checkoutPath: (label) => (label === "main" ? main : wt),
    now: () => new Date(),
    pollMs: 50,
    stopGraceMs: 2000,
    ...extra,
  };
  const e = new Environments(deps, dir);
  envs.push(e);
  return e;
}

async function until<T>(fn: () => T | undefined | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 25));
  }
}

const settled = (e: Environments, copy: string) => until(() => e.list().find((c) => c.copy === copy)?.recent.at(-1));

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "omp-env-"));
  main = join(tmp, "main");
  wt = join(tmp, "wt");
  mkdirSync(main);
  mkdirSync(wt);
  envs = [];
  delivered = [];
});

afterEach(async () => {
  for (const e of envs) {
    for (const c of e.list()) {
      if (c.services.some((s) => s.pid)) {
        try {
          e.request(OWNER, { env: c.copy, action: "stop" });
        } catch {}
      }
    }
  }
  await new Promise((r) => setTimeout(r, 300));
  for (const e of envs) {
    for (const c of e.list()) for (const s of c.services) if (s.pid) try { process.kill(-s.pid, "SIGKILL"); } catch {}
  }
  rmSync(tmp, { recursive: true, force: true });
});

const web = (extra: Record<string, unknown> = {}, env: Record<string, unknown> = {}) => ({
  url: "http://localhost:9000",
  services: { web: { start: "touch ready; echo up; exec sleep 30", ready: "test -f ready", ...extra } },
  ...env,
});

describe("waiting for a lock", () => {
  const locked = (env: Record<string, unknown> = {}) => makeConfig({ dev: web({ startLock: "heavy" }, env) });
  const dev = (e: Environments) => e.list()[0];

  /** The stand runs from main, and someone else holds the only slot. */
  async function busy(config: CompiledConfig, extra: Partial<EnvDeps> = {}) {
    const e = make(config, undefined, extra);
    const s = e.request(OWNER, { env: "dev", action: "start" });
    await e.wait(s.op!.id, 5000, "owner");
    const free = await acquire(
      specsFor(config, main, ["heavy"]),
      { label: "other", command: "build", root: main },
      { waitMs: 1000, onWait: () => {}, held: new Set() },
    );
    return { e, free, pid: dev(e).services[0].pid! };
  }

  test("a restart leaves the old services running until the slot is free", async () => {
    const config = locked();
    let late = 0;
    const { e, free, pid } = await busy(config, { now: () => new Date(Date.now() + late) });
    const r = e.request(IMPL, { env: "dev", action: "restart" });
    expect(r.text).toContain("nothing is stopped");
    late = 21 * 60_000;
    expect(dev(e).services[0]).toMatchObject({ phase: "running", pid });
    expect(dev(e).source?.label).toBe("main");
    expect(envLine(dev(e))).toContain("still serving main@-");
    expect(envLine(dev(e))).toContain("restart from implementer#1 waiting for a slot");
    free();
    const done = await e.wait(r.op!.id, 5000, "implementer");
    expect(done.text).toMatch(/READY — .* serves implementer#1 @ - \(started in \S+, waited 21m0\ds\)$/);
    expect(dev(e).services[0].pid).not.toBe(pid);
    expect(alive(pid)).toBe(false);
    expect(readLocks(config, main)[0]).toMatchObject({ holders: [], waiting: [] });
  });

  test("restarts of one checkout merge while waiting", async () => {
    const { e, free } = await busy(locked());
    const a = e.request(IMPL, { env: "dev", action: "restart", from: "main" });
    const b = e.request(actor("review", 1, "review"), { env: "dev", action: "restart", from: "main" });
    expect(b.op!.id).toBe(a.op!.id);
    free();
    await until(() => dev(e).queue.length === 0);
    expect(dev(e).recent.filter((o) => o.action === "restart")).toHaveLength(1);
    expect(delivered.map((d) => d.to.role).sort()).toEqual(["implementer", "review"]);
  });

  test("a restart that gives up leaves the old services running", async () => {
    const { e, free, pid } = await busy(locked(), { lockWaitMs: 100 });
    const r = e.request(IMPL, { env: "dev", action: "restart" });
    const done = await e.wait(r.op!.id, 5000, "implementer");
    expect(done.text).toContain("FAILED");
    expect(done.text).toContain("dev still serves main @");
    expect(dev(e).services[0]).toMatchObject({ phase: "running", pid });
    free();
  });

  test("a hold placed during the wait keeps the restart from running, and the holder's own ops run", async () => {
    const config = locked({ tasks: { look: { command: "true" } } });
    const { e, free, pid } = await busy(config);
    const r = e.request(IMPL, { env: "dev", action: "restart" });
    e.request(QA, { env: "dev", action: "hold", reason: "sweep" });
    expect(dev(e).queue[0].state).toBe("queued");
    const look = e.request(QA, { env: "dev", action: "run", task: "look" });
    expect((await e.wait(look.op!.id, 5000, "qa")).text).toContain("DONE");
    free();
    // The slot is granted to the held restart, which gives it back.
    await until(() => readLocks(config, main)[0].waiting.length === 0 && readLocks(config, main)[0].holders.length === 0);
    expect(dev(e).services[0]).toMatchObject({ phase: "running", pid });
    expect(dev(e).queue[0].state).toBe("queued");
    e.request(QA, { env: "dev", action: "release" });
    expect((await e.wait(r.op!.id, 5000, "implementer")).text).toContain("serves implementer#1");
  });

  test("a hold released during the wait keeps the restart's place in line", async () => {
    const config = locked();
    const { e, free } = await busy(config);
    const r = e.request(IMPL, { env: "dev", action: "restart" });
    e.request(QA, { env: "dev", action: "hold", reason: "sweep" });
    e.request(QA, { env: "dev", action: "release" });
    expect(dev(e).queue[0]).toMatchObject({ state: "waiting", progress: expect.stringContaining("waiting for heavy") });
    expect(readLocks(config, main)[0].waiting).toHaveLength(1);
    free();
    expect((await e.wait(r.op!.id, 5000, "implementer")).text).toContain("READY");
    expect(dev(e).recent.filter((o) => o.action === "restart")).toHaveLength(1);
  });

  test("a task waits before it stops the services, and takes the slot once for itself and their start", async () => {
    const config = locked({ tasks: { reset: { command: "true", services: "restart", lock: "heavy" } } });
    const { e, free, pid } = await busy(config);
    const r = e.request(QA, { env: "dev", action: "run", task: "reset" });
    expect(dev(e).queue[0].state).toBe("waiting");
    expect(dev(e).services[0]).toMatchObject({ phase: "running", pid });
    free();
    expect((await e.wait(r.op!.id, 5000, "qa")).text).toMatch(/DONE \(exit 0, /);
    expect(dev(e).services[0].phase).toBe("running");
    expect(dev(e).services[0].pid).not.toBe(pid);
  });

  test("a start of services that already run takes no slot", async () => {
    const { e, free } = await busy(locked());
    const r = e.request(OWNER, { env: "dev", action: "start" });
    expect((await e.wait(r.op!.id, 2000, "owner")).text).toContain("READY");
    free();
  });

  test("a waiting restart survives a restart of the hub", async () => {
    const config = locked();
    const { e, free, pid } = await busy(config);
    const r = e.request(IMPL, { env: "dev", action: "restart" });
    const dir = join(tmp, "next");
    cpSync(join(tmp, "state"), dir, { recursive: true });
    const next = make(config, dir);
    expect(dev(next).queue).toMatchObject([{ id: r.op!.id, state: "queued" }]);
    expect(dev(next).services[0]).toMatchObject({ phase: "running", pid });
    e.request(QA, { env: "dev", action: "hold", reason: "the old hub is gone" });
    await next.tick();
    free();
    expect((await next.wait(r.op!.id, 5000, "implementer")).text).toContain("READY");
  });
});

describe("turns", () => {
  const FLOWS = actor("business");
  const MIN = 60_000;
  const dev = (e: Environments) => e.list()[0];
  const holders = (e: Environments) => dev(e).hold?.holders.map((h) => h.label);
  const told = (role: string, text: string) => delivered.filter((d) => d.to.role === role && d.content.includes(text));

  /** A stand with turns; `clock.late` moves the hub's time on. */
  function stand(service: Record<string, unknown> = {}, env: Record<string, unknown> = {}) {
    const clock = { late: 0 };
    const config = makeConfig({ dev: web(service, { turnMinutes: 15, holdMinutes: 45, access: { hold: ["qa"] }, ...env }) });
    const e = make(config, undefined, { now: () => new Date(Date.now() + clock.late) });
    const run = async (who: EnvActor, action: "start" | "restart", from = "main") => {
      const r = e.request(who, { env: "dev", action, from });
      return (await e.wait(r.op!.id, 5000, who.label)).text;
    };
    const left = () => (Date.parse(dev(e).hold!.until) - Date.now() - clock.late) / MIN;
    return { e, clock, run, left };
  }

  test("a restart gives its requester the stand; the next one runs on release", async () => {
    const { e, left } = stand();
    const mine = e.request(QA, { env: "dev", action: "restart" });
    const next = e.request(IMPL, { env: "dev", action: "restart" });
    const text = (await e.wait(mine.op!.id, 5000, "qa")).text;
    expect(text).toContain("It is yours for 15 min");
    expect(text).toEndWith("; next: implementer");
    expect(dev(e).source?.label).toBe("main");
    expect(dev(e).queue).toMatchObject([{ id: next.op!.id, state: "queued" }]);
    expect(left()).toBeGreaterThan(14.9);
    expect(envLine(dev(e))).toContain("turn of qa until");
    e.request(QA, { env: "dev", action: "release" });
    expect((await e.wait(next.op!.id, 5000, "implementer")).text).toContain("serves implementer#1");
    expect(holders(e)).toEqual(["implementer"]);
  });

  test("a turn runs out: the holder hears who waits, then who is next", async () => {
    const { e, clock, run } = stand();
    await run(QA, "restart");
    const next = e.request(IMPL, { env: "dev", action: "restart" });
    expect(next.text).toContain("behind the turn of qa");
    expect(told("qa", "implementer waits to restart it from implementer#1")).toHaveLength(1);
    clock.late = 14 * MIN;
    await e.tick();
    expect(dev(e).queue[0].state).toBe("queued");
    clock.late = 16 * MIN;
    await e.tick();
    expect((await e.wait(next.op!.id, 5000, "implementer")).text).toContain("serves implementer#1");
    expect(told("qa", "your turn ended; next: implementer, restart from implementer#1")).toHaveLength(1);
  });

  test("a shared turn ends with its last holder, also for the other holder's own restart", async () => {
    const { e } = stand();
    const REVIEW = actor("review", 1, "review");
    const r = e.request(QA, { env: "dev", action: "restart" });
    // Queued while QA's restart runs: it wants the same thing, so it is done with it.
    const early = e.request(FLOWS, { env: "dev", action: "start", from: "main" });
    await e.wait(r.op!.id, 5000, "qa");
    expect((await e.wait(early.op!.id, 100, "business")).text).toContain("It is for qa, business for 15 min");
    const pid = dev(e).services[0].pid;
    const share = e.request(REVIEW, { env: "dev", action: "start", from: "main" });
    expect(share.op).toBeUndefined();
    expect(share.text).toContain("you share it with qa, business for 15 min");
    expect(holders(e)).toEqual(["qa", "business", "review"]);
    expect(dev(e).queue).toHaveLength(0);
    expect(dev(e).services[0].pid).toBe(pid);
    e.request(REVIEW, { env: "dev", action: "release" });

    const again = e.request(QA, { env: "dev", action: "restart", from: "implementer#1" });
    expect(dev(e).queue[0].state).toBe("queued");
    expect(told("business", "qa waits to restart it")).toHaveLength(1);
    expect(told("qa", "qa waits")).toHaveLength(0);
    // Without `hold` access a holder may still give its turn up.
    expect(e.request(FLOWS, { env: "dev", action: "release" }).text).toContain("qa still has it");
    expect((await e.wait(again.op!.id, 5000, "qa")).text).toContain("serves implementer#1");
    expect(holders(e)).toEqual(["qa"]);
  });

  test("a holder's restarts run at once but don't renew its turn while others wait", async () => {
    const { e, clock, run, left } = stand();
    await run(IMPL, "restart", "implementer#1");
    clock.late = 5 * MIN;
    await run(IMPL, "restart", "implementer#1");
    expect(left()).toBeGreaterThan(14.9);
    clock.late = 10 * MIN;
    const next = e.request(QA, { env: "dev", action: "restart" });
    expect(await run(IMPL, "restart", "implementer#1")).toContain("; next: qa");
    expect(left()).toBeGreaterThan(9.9);
    expect(left()).toBeLessThan(10.2);
    expect(dev(e).queue).toMatchObject([{ id: next.op!.id, state: "queued" }]);
  });

  test("while others wait, a hold ends holdMinutes after the turn began", async () => {
    const { e, clock, run } = stand();
    await run(QA, "restart");
    const since = Date.parse(dev(e).hold!.since);
    e.request(QA, { env: "dev", action: "hold", reason: "sweep" });
    expect(dev(e).hold!.turn).toBeUndefined();
    const next = e.request(IMPL, { env: "dev", action: "restart" });
    clock.late = 40 * MIN;
    expect(e.request(QA, { env: "dev", action: "hold" }).text).toContain("no longer: implementer waits");
    expect((Date.parse(dev(e).hold!.until) - since) / MIN).toBeCloseTo(45, 1);
    clock.late = 46 * MIN;
    await e.tick();
    expect((await e.wait(next.op!.id, 5000, "implementer")).text).toContain("READY");
    expect(told("qa", "your hold ended")).toHaveLength(1);
  });

  test("a failed restart gives no turn", async () => {
    const { e } = stand({ start: 'case "$OMP_TEAM_CHECKOUT" in */wt) exit 3;; esac; touch ready; exec sleep 30' });
    const bad = e.request(IMPL, { env: "dev", action: "restart" });
    const next = e.request(QA, { env: "dev", action: "restart" });
    expect((await e.wait(bad.op!.id, 5000, "implementer")).text).not.toContain("It is yours");
    expect((await e.wait(next.op!.id, 5000, "qa")).text).toContain("It is yours for 15 min");
  });

  test("the owner's restart ends an agent's turn and tells it; the owner's release clears the owner's", async () => {
    const { e, run } = stand();
    await run(QA, "restart");
    await run(OWNER, "restart", "implementer#1");
    expect(told("qa", "owner ran restart from implementer#1; your turn is over")).toHaveLength(1);
    expect(holders(e)).toEqual(["owner"]);
    const next = e.request(QA, { env: "dev", action: "restart" });
    expect(dev(e).queue[0].state).toBe("queued");
    e.request(OWNER, { env: "dev", action: "release" });
    expect((await e.wait(next.op!.id, 5000, "qa")).text).toContain("READY");
  });
});

describe("environments", () => {
  test("start: ready probe, READY message, logs", async () => {
    const e = make(makeConfig({ dev: web() }));
    const { op } = e.request(IMPL, { env: "dev", action: "start", from: "main" });
    const done = await e.wait(op!.id, 5000, "nobody");
    expect(done.done).toBe(true);
    const view = e.list()[0];
    expect(view.services[0].phase).toBe("running");
    expect(done.text).toContain("READY");
    expect(done.text).toContain("serves main @");
    expect(e.logs("dev", { service: "web" }).text).toContain("up");
    e.request(OWNER, { env: "dev", action: "stop" });
    await settled(e, "dev");
  });

  test("a service that exits before ready fails the op", async () => {
    const e = make(makeConfig({ dev: web({ start: "exit 3", ready: "test -f never" }) }));
    e.request(IMPL, { env: "dev", action: "start" });
    const last = await settled(e, "dev");
    expect(last.state).toBe("failed");
    expect(last.result).toContain("FAILED");
    expect(last.result).toContain("exited 3 before ready");
    expect(delivered).toHaveLength(1);
    expect(delivered[0].content).toStartWith("[env] ");
  });

  test("stop kills the whole process group", async () => {
    const e = make(makeConfig({ dev: web({ start: "sleep 30 & exec sleep 30", ready: undefined }) }));
    e.request(OWNER, { env: "dev", action: "start" });
    await settled(e, "dev");
    const pid = e.list()[0].services[0].pid!;
    expect(Bun.spawnSync(["pgrep", "-g", String(pid)]).stdout.toString().trim()).not.toBe("");
    e.request(OWNER, { env: "dev", action: "stop" });
    await until(() => e.list()[0].recent.length === 2);
    expect(Bun.spawnSync(["pgrep", "-g", String(pid)]).stdout.toString().trim()).toBe("");
  });

  test("a hold queues others' restarts, merges them, and the owner bypasses it", async () => {
    const e = make(makeConfig({ dev: web() }));
    e.request(QA, { env: "dev", action: "hold", reason: "sweep" });
    const a = e.request(IMPL, { env: "dev", action: "restart", from: "main" });
    const b = e.request(actor("review", 1, "review"), { env: "dev", action: "restart", from: "main" });
    expect(b.op!.id).toBe(a.op!.id);
    expect(a.text).toContain("behind hold by qa");
    const merged = e.list()[0].queue;
    expect(merged).toHaveLength(1);
    expect(merged[0].by).toEqual(["implementer", "review"]);
    expect(merged[0].state).toBe("queued");
    const o = e.request(OWNER, { env: "dev", action: "start", from: "main" });
    await e.wait(o.op!.id, 5000, "owner");
    expect(e.list()[0].services[0].phase).toBe("running");
    expect(e.list()[0].queue).toHaveLength(1);
    e.request(QA, { env: "dev", action: "release" });
    await until(() => e.list()[0].queue.length === 0);
    const readyMsgs = delivered.filter((d) => d.content.includes("READY"));
    expect(readyMsgs.map((d) => d.to.role).sort()).toEqual(["implementer", "review"]);
  });

  test("access lists deny other roles", () => {
    const e = make(makeConfig({ dev: web({}, { access: { stop: ["qa"] } }) }));
    expect(() => e.request(IMPL, { env: "dev", action: "stop" })).toThrow(/allowed: qa/);
    expect(e.request(QA, { env: "dev", action: "stop" }).text).toContain("stop dev");
    expect(e.list(IMPL)[0].may).not.toContain("stop");
  });

  test("a task with dependencies stops and restarts the services", async () => {
    const log = join(tmp, "order");
    const e = make(
      makeConfig({
        dev: web(
          {},
          {
            tasks: {
              prep: { command: `echo prep >> ${log}` },
              reset: { command: `echo reset >> ${log}`, dependsOn: ["prep"], services: "restart" },
            },
          },
        ),
      }),
    );
    const s = e.request(OWNER, { env: "dev", action: "start" });
    await e.wait(s.op!.id, 5000, "owner");
    const pid1 = e.list()[0].services[0].pid;
    const r = e.request(QA, { env: "dev", action: "run", task: "reset" });
    const done = await e.wait(r.op!.id, 8000, "qa");
    expect(done.text).toContain("DONE");
    expect(readFileSync(log, "utf8")).toBe("prep\nreset\n");
    const after = e.list()[0].services[0];
    expect(after.phase).toBe("running");
    expect(after.pid).not.toBe(pid1);
  });

  test("a start task serves the requester's checkout first", async () => {
    const e = make(
      makeConfig({ dev: web({}, { tasks: { probe: { command: 'echo "$OMP_TEAM_CHECKOUT" > "$OMP_TEAM_MAIN/probe"', services: "start" } } }) }),
    );
    const s = e.request(OWNER, { env: "dev", action: "start" });
    await e.wait(s.op!.id, 5000, "owner");
    const pid1 = e.list()[0].services[0].pid;
    expect(e.list()[0].source?.label).toBe("main");
    const r = e.request(IMPL, { env: "dev", action: "run", task: "probe" });
    expect((await e.wait(r.op!.id, 8000, "implementer")).text).toContain("DONE");
    const after = e.list()[0];
    expect(after.source?.label).toBe("implementer#1");
    expect(after.services[0].phase).toBe("running");
    expect(after.services[0].pid).not.toBe(pid1);
    expect(readFileSync(join(main, "probe"), "utf8").trim()).toBe(wt);
  });

  test("a start task needs start access", () => {
    const e = make(
      makeConfig({ dev: web({}, { tasks: { probe: { command: "true", services: "start" } }, access: { start: ["qa"], run: ["qa", "implementer"] } }) }),
    );
    expect(() => e.request(IMPL, { env: "dev", action: "run", task: "probe" })).toThrow(/starts dev's services, and start is allowed for qa/);
  });

  test("a second supervisor adopts running services and notices a killed one", async () => {
    const config = makeConfig({ dev: web() });
    const e = make(config);
    const s = e.request(OWNER, { env: "dev", action: "start" });
    await e.wait(s.op!.id, 5000, "owner");
    const pid = e.list()[0].services[0].pid!;
    const e2 = make(config);
    expect(e2.list()[0].services[0]).toMatchObject({ phase: "running", pid });
    process.kill(pid, "SIGKILL");
    await until(() => !alive(pid));
    await e2.tick();
    expect(e2.list()[0].services[0].phase).toBe("failed");
  });

  test("per-worktree copies get their own slot and ports", () => {
    const e = make(
      makeConfig({
        game: { copies: "per-worktree", url: "tcp://localhost:${port:9000}", services: { w: { start: "exec sleep 30" } } },
      }),
    );
    const views = e.list();
    expect(views.map((v) => v.copy)).toEqual(["game@main", "game@implementer-1", "game@implementer-2", "game@review"]);
    expect(views.find((v) => v.copy === "game@implementer-1")?.url).toBe("tcp://localhost:9001");
    expect(views[0].url).toBe("tcp://localhost:9000");
    // an implementer#1 addressing the env id gets its own copy
    expect(e.request(IMPL, { env: "game", action: "hold", reason: "x" }).text).toContain("held game@implementer-1");
    expect(() => e.request(OWNER, { env: "game@review", action: "start", from: "main" })).toThrow(/serves its own checkout/);
  });

  test("a requester that waited gets no message", async () => {
    const e = make(makeConfig({ dev: web() }));
    const { op } = e.request(IMPL, { env: "dev", action: "start" });
    const done = await e.wait(op!.id, 5000, "implementer");
    expect(done.done).toBe(true);
    await settled(e, "dev");
    expect(delivered).toHaveLength(0);
    const last = e.list()[0].recent.at(-1) as { state: EnvOp["state"] };
    expect(last.state).toBe("done");
  });
});
