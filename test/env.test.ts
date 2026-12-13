import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config/load.ts";
import type { CompiledConfig } from "../src/config/schema.ts";
import { type EnvDeps, Environments } from "../src/env/manager.ts";
import type { EnvActor, EnvOp } from "../src/env/types.ts";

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

function make(config: CompiledConfig, dir = join(tmp, "state")): Environments {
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
