// Scheduler decisions with a fake clock, fake live sessions, a recording inbox and session starts the test settles.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CompiledConfig, ScheduleDef } from "../src/config/schema.ts";
import { parseCron } from "../src/schedule/cron.ts";
import { Scheduler, type SchedulerDeps } from "../src/schedule/scheduler.ts";
import { starterConfig } from "./helpers.ts";

function configWith(over: Partial<ScheduleDef> = {}): CompiledConfig {
  const def: ScheduleDef = { id: "nightly", role: "qa", cron: parseCron("0 1 * * *"), cronText: "0 1 * * *", prompt: "go", whenStopped: "start", catchUp: true, enabled: true, ...over };
  return { ...starterConfig(), schedules: new Map([[def.id, def]]) };
}

function harness(start: Date, state = join(mkdtempSync(join(tmpdir(), "omp-team-sched-")), "schedules.json")) {
  const clock = { now: start };
  const notices: string[] = [];
  const enqueued: { role: string; content: string }[] = [];
  const starts: { role: string; resolve: (detail: string) => void; reject: (error: Error) => void }[] = [];
  const live: string[] = [];
  let alive = true;
  const deps: SchedulerDeps = {
    now: () => clock.now,
    liveLabels: () => [...live],
    isLive: () => alive,
    enqueue: (role, content) => {
      enqueued.push({ role, content });
      return `item-${enqueued.length}`;
    },
    start: (role) => {
      const { promise, resolve, reject } = Promise.withResolvers<string>();
      starts.push({ role, resolve, reject });
      return promise;
    },
    notify: (title, text) => notices.push(`${title}: ${text}`),
    changed: () => {},
  };
  return { clock, notices, enqueued, starts, live, make: () => new Scheduler(deps, state), setAlive: (v: boolean) => (alive = v) };
}

const local = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m);

describe("scheduler", () => {
  test("first tick sets a baseline; a due fire is an envelope for the live role, taken then done", () => {
    const h = harness(local(12, 0, 30));
    const s = h.make();
    const config = configWith();
    s.tick(config);
    expect(s.list(config)[0]!.lastFire).toBe(local(12, 0, 30).toISOString());
    expect(h.enqueued).toHaveLength(0);

    h.live.push("qa");
    h.clock.now = local(12, 1, 0);
    s.tick(config);
    expect(s.list(config)[0]!.current).toMatchObject({ outcome: "queued", item: "item-1", detail: "queued for qa (live: qa)" });
    expect(h.enqueued[0]).toEqual({ role: "qa", content: expect.stringMatching(/^\[schedule nightly\] go\n\(Scheduled run/) });
    expect(h.starts).toHaveLength(0);

    s.taken(["other"], "qa", 1, "qa");
    expect(s.list(config)[0]!.current?.outcome).toBe("queued");
    s.taken(["item-1"], "qa", 1, "qa");
    expect(s.list(config)[0]!.current).toMatchObject({ outcome: "taken", by: { role: "qa", instance: 1, label: "qa" }, detail: "taken by qa" });
    s.idle("qa", 2);
    expect(s.list(config)[0]!.current?.outcome).toBe("taken");
    s.idle("qa", 1);
    const view = s.list(config)[0]!;
    expect(view.current).toBeUndefined();
    expect(view.last).toMatchObject({ outcome: "done", detail: "qa finished its turn", trigger: "schedule" });
    expect(view.last?.endedAt).toBeString();
  });

  test("no live session: whenStopped start opens the role, then queues the envelope", async () => {
    const h = harness(local(12, 10));
    const s = h.make();
    const config = configWith();
    const pending = s.runNow(config, "nightly");
    expect(s.list(config)[0]!.current).toMatchObject({ outcome: "queued", detail: "starting qa" });
    expect(h.starts.map((x) => x.role)).toEqual(["qa"]);
    expect(h.enqueued).toHaveLength(0);
    h.starts[0]!.resolve("started qa");
    expect(await pending).toMatchObject({ outcome: "queued", item: "item-1", detail: "queued for qa; started qa", trigger: "manual" });
    expect(h.enqueued[0]!.content).toContain("Started from the board/CLI");
  });

  test("a failed start skips the run, notifies and queues nothing", async () => {
    const h = harness(local(12, 10));
    const s = h.make();
    const config = configWith();
    const pending = s.runNow(config, "nightly");
    h.starts[0]!.reject(new Error("boom"));
    expect(await pending).toMatchObject({ outcome: "skipped", detail: "could not start qa: boom" });
    expect(s.list(config)[0]!.current).toBeUndefined();
    expect(h.notices).toEqual(["schedule nightly: skipped: could not start qa: boom"]);
    expect(h.enqueued).toHaveLength(0);
  });

  test("whenStopped skip records a skipped run without starting or notifying", async () => {
    const h = harness(local(12, 10));
    const s = h.make();
    const config = configWith({ whenStopped: "skip" });
    expect(await s.runNow(config, "nightly")).toMatchObject({ outcome: "skipped", detail: "qa not running (whenStopped: skip)" });
    expect(h.starts).toHaveLength(0);
    expect(h.enqueued).toHaveLength(0);
    expect(h.notices).toHaveLength(0);
  });

  test("a run in flight makes the next fire skip; the current run stays", async () => {
    const h = harness(local(12, 10));
    const s = h.make();
    const config = configWith();
    h.live.push("qa");
    await s.runNow(config, "nightly");
    expect(await s.runNow(config, "nightly")).toMatchObject({ outcome: "skipped", detail: "previous run still queued for qa" });
    expect(s.list(config)[0]!.current).toMatchObject({ outcome: "queued", item: "item-1" });
    s.taken(["item-1"], "qa", 2, "qa#2");
    expect(await s.runNow(config, "nightly")).toMatchObject({ detail: "previous run still in qa#2" });
    expect(h.notices).toEqual(["schedule nightly: skipped, previous run still queued for qa", "schedule nightly: skipped, previous run still in qa#2"]);
    expect(h.enqueued).toHaveLength(1);
  });

  test("missed fires: catchUp off skips silently, catchUp on runs once", () => {
    for (const catchUp of [false, true]) {
      const h = harness(local(12, 0, 30));
      h.live.push("qa");
      const s = h.make();
      const config = configWith({ catchUp });
      s.tick(config);
      h.clock.now = local(14, 12, 0); // two nights missed
      s.tick(config);
      s.tick(config);
      expect(h.enqueued).toHaveLength(catchUp ? 1 : 0);
      expect(h.notices).toHaveLength(0);
      if (!catchUp) expect(s.list(config)[0]!.last?.detail).toStartWith("missed at 2026-12-12 01:00");
    }
  });

  test("run now fires a disabled schedule; an unknown id is a 404", async () => {
    const h = harness(local(12, 10));
    h.live.push("qa");
    const s = h.make();
    const config = configWith({ enabled: false });
    s.tick(config);
    expect(s.list(config)[0]!.next).toBeNull();
    expect((await s.runNow(config, "nightly")).outcome).toBe("queued");
    await expect(s.runNow(config, "nope")).rejects.toThrow("team: no schedule nope");
  });

  test("after a restart a taken run whose session never came back ends, after a grace period", () => {
    const h = harness(local(12, 10));
    const config = configWith();
    h.live.push("qa");
    const first = h.make();
    void first.runNow(config, "nightly");
    first.taken(["item-1"], "qa", 1, "qa");

    h.setAlive(false);
    const second = h.make();
    expect(second.list(config)[0]!.current?.outcome).toBe("taken");
    h.clock.now = local(12, 10, 1);
    second.tick(config);
    expect(second.list(config)[0]!.current?.outcome).toBe("taken");
    h.clock.now = local(12, 10, 3);
    second.tick(config);
    const view = second.list(config)[0]!;
    expect(view.current).toBeUndefined();
    expect(view.last).toMatchObject({ outcome: "ended", detail: "qa closed before its turn ended" });
    expect(h.notices).toEqual(["schedule nightly: qa closed before its turn ended"]);
  });
});

