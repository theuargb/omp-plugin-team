// Scheduler decisions with a fake clock, fake delivery and launches whose exit the test controls.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompiledConfig, ScheduleDef } from "../src/config/schema.ts";
import { parseCron } from "../src/schedule/cron.ts";
import { Scheduler, type SchedulerDeps } from "../src/schedule/scheduler.ts";
import { starterConfig } from "./helpers.ts";

function configWith(over: Partial<ScheduleDef> = {}): CompiledConfig {
  const def: ScheduleDef = { id: "nightly", role: "qa", cron: parseCron("0 1 * * *"), cronText: "0 1 * * *", prompt: "go", maxTime: "1h", catchUp: true, enabled: true, ...over };
  return { ...starterConfig(), schedules: new Map([[def.id, def]]) };
}

function harness(start: Date, state = join(mkdtempSync(join(tmpdir(), "omp-team-sched-")), "schedules.json")) {
  const clock = { now: start };
  const notices: string[] = [];
  const launches: { prompt: string; exit: (code: number) => void }[] = [];
  let live: string | undefined;
  let alive = true;
  const deps: SchedulerDeps = {
    now: () => clock.now,
    deliver: () => live,
    launch: (_def, prompt) => {
      const { promise, resolve } = Promise.withResolvers<number>();
      launches.push({ prompt, exit: resolve });
      return { pid: 4242, exited: promise };
    },
    notify: (title, text) => notices.push(`${title}: ${text}`),
    changed: () => {},
    isAlive: () => alive,
  };
  const make = () => new Scheduler(deps, { state, runs: join(tmpdir(), "omp-team-sched-runs") });
  return {
    clock,
    notices,
    launches,
    make,
    setLive: (label: string | undefined) => (live = label),
    setAlive: (v: boolean) => (alive = v),
  };
}

const local = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

describe("scheduler", () => {
  test("first tick sets a baseline; a due fire goes to a live session, else runs headless", async () => {
    const h = harness(local(12, 0, 30));
    const s = h.make();
    const config = configWith();
    s.tick(config);
    expect(s.list(config)[0]!.lastFire).toBe(local(12, 0, 30).toISOString());
    expect(h.launches).toHaveLength(0);

    h.setLive("qa");
    h.clock.now = local(12, 1, 0);
    s.tick(config);
    expect(s.list(config)[0]!.last).toMatchObject({ outcome: "delivered", detail: "delivered to qa" });
    expect(h.launches).toHaveLength(0);

    h.setLive(undefined);
    h.clock.now = local(13, 1, 0);
    s.tick(config);
    const view = s.list(config)[0]!;
    expect(view.last?.outcome).toBe("started");
    expect(view.running?.pid).toBe(4242);
    expect(h.launches[0]!.prompt).toStartWith("[schedule nightly] go\n(Scheduled run");

    h.clock.now = local(14, 1, 0);
    s.tick(config);
    expect(s.list(config)[0]!.last).toMatchObject({ outcome: "skipped", detail: "previous run (pid 4242) still going" });
    expect(h.notices).toEqual(["schedule nightly: skipped, previous run (pid 4242) still going"]);

    h.launches[0]!.exit(3);
    await Bun.sleep(0);
    expect(s.list(config)[0]!.last).toMatchObject({ outcome: "failed", exitCode: 3 });
    expect(s.list(config)[0]!.running).toBeUndefined();
    expect(h.notices[1]).toContain("run failed (exit 3)");
  });

  test("missed fires: catchUp off skips silently, catchUp on runs once", () => {
    for (const catchUp of [false, true]) {
      const h = harness(local(12, 0, 30));
      const s = h.make();
      const config = configWith({ catchUp });
      s.tick(config);
      h.clock.now = local(14, 12, 0); // two nights missed
      s.tick(config);
      s.tick(config);
      expect(h.launches).toHaveLength(catchUp ? 1 : 0);
      expect(h.notices).toHaveLength(0);
      if (!catchUp) expect(s.list(config)[0]!.last?.detail).toStartWith("missed at 2026-12-12 01:00");
    }
  });

  test("run now fires a disabled schedule", () => {
    const h = harness(local(12, 10));
    const s = h.make();
    const config = configWith({ enabled: false });
    s.tick(config);
    expect(s.list(config)[0]!.next).toBeNull();
    expect(s.runNow(config, "nightly").outcome).toBe("started");
    expect(h.launches[0]!.prompt).toContain("Started from the board/CLI");
    expect(() => s.runNow(config, "nope")).toThrow("team: no schedule nope");
  });

  test("state survives a restart; a run whose omp died meanwhile becomes ended", () => {
    const h = harness(local(12, 0, 30));
    const config = configWith();
    const first = h.make();
    first.tick(config);
    h.clock.now = local(12, 1, 0);
    first.tick(config);
    expect(first.list(config)[0]!.running?.pid).toBe(4242);

    h.setAlive(false);
    const second = h.make();
    const view = second.list(config)[0]!;
    expect(view.lastFire).toBe(local(12, 1, 0).toISOString());
    expect(view.running).toBeUndefined();
    expect(view.last).toMatchObject({ outcome: "ended", detail: "exit status unknown (the hub restarted during the run)" });
  });
});
