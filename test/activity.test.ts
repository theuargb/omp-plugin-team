// The activity feed: card events, env results, schedule runs and owner notices merged newest first.
import { describe, expect, test } from "bun:test";
import type { EnvView } from "../src/env/types.ts";
import type { CardEvent } from "../src/hub/events.ts";
import type { Notice } from "../src/hub/notify.ts";
import type { ScheduleView } from "../src/schedule/scheduler.ts";
import { buildActivity, cardEventText, groupActivity } from "../src/shared/activity.ts";

const move: CardEvent = { at: "2026-12-01T10:00:04Z", actor: "owner", op: "move", id: "T-0001", from: "open", to: "handed-off", note: "why" };

const env = (recent: EnvView["recent"]): EnvView => ({ copy: "dev", env: "dev", slot: 0, services: [], tasks: [], queue: [], recent });

const schedule: ScheduleView = {
  id: "nightly",
  role: "qa",
  cron: "0 3 * * *",
  prompt: "smoke",
  enabled: true,
  whenStopped: "start",
  next: null,
  last: { at: "2026-12-01T10:00:02Z", outcome: "done", detail: "qa finished its turn", trigger: "manual" },
};

const notices: Notice[] = [
  { at: "2026-12-01T10:00:05Z", kind: "env", title: "dev", text: "failed" },
  { at: "2026-12-01T10:00:01Z", kind: "owner-ping", title: "T-0002", text: "needs you" },
  { at: "2026-12-01T10:00:06Z", kind: "schedule", title: "nightly", text: "ok" },
];

describe("activity feed", () => {
  test("merges all sources newest first and cuts to the limit", () => {
    const src = {
      events: [move],
      envs: [env([{ at: "2026-12-01T10:00:03Z", action: "start", by: ["owner"], state: "done", result: "started\nmore" }])],
      schedules: [schedule],
      notices,
    };
    const items = buildActivity(src, 10);
    expect(items.map((i) => i.kind)).toEqual(["card", "env", "schedule", "notice"]);
    expect(items[1]).toMatchObject({ actor: "owner", action: "started it", detail: "started", tone: "info", ref: "dev" });
    expect(items[2]).toMatchObject({ actor: "qa", action: "finished the run", detail: "qa finished its turn", tone: "info", ref: "nightly" });
    expect(buildActivity(src, 2).map((i) => i.kind)).toEqual(["card", "env"]);
  });

  test("env and schedule notices are dropped; owner pings stay", () => {
    const items = buildActivity({ events: [], envs: [], schedules: [], notices }, 10);
    expect(items).toEqual([{ kind: "notice", at: "2026-12-01T10:00:01Z", actor: "", action: "T-0002", detail: "needs you", tone: "warn" }]);
  });

  test("a run in flight shows when its session took it, by that session", () => {
    const current = {
      at: "2026-12-01T10:00:00Z",
      trigger: "schedule" as const,
      outcome: "taken" as const,
      detail: "taken by qa#2",
      by: { role: "qa", instance: 2, label: "qa#2" },
      takenAt: "2026-12-01T10:00:07Z",
    };
    const items = buildActivity({ events: [], envs: [], schedules: [{ ...schedule, current }], notices: [] }, 10);
    expect(items.map((i) => [i.at, i.actor, i.action, i.detail])).toEqual([
      ["2026-12-01T10:00:07Z", "qa#2", "started the run", "taken by qa#2"],
      ["2026-12-01T10:00:02Z", "qa", "finished the run", "qa finished its turn"],
    ]);
  });

  test("a failed env op is a failure", () => {
    const items = buildActivity({ events: [], envs: [env([{ at: "2026-12-01T10:00:03Z", action: "run", target: "seed", by: ["qa#1"], state: "failed", result: "exit 1" }])], schedules: [], notices: [] }, 10);
    expect(items[0]).toMatchObject({ tone: "fail", action: "could not run seed", detail: "exit 1" });
  });

  test("an env result does not repeat its own name", () => {
    const recent: EnvView["recent"] = [{ at: "2026-12-01T10:00:03Z", action: "restart", by: ["qa#1"], state: "done", result: "dev restart for qa#1: READY — http://localhost:3000" }];
    expect(buildActivity({ events: [], envs: [env(recent)], schedules: [], notices: [] }, 10)[0]).toMatchObject({ action: "restarted it", detail: "READY — http://localhost:3000" });
  });

  test("card events read as sentences; a comment to the owner waits on them and hides its notice", () => {
    const at = "2026-12-01T10:00:00Z";
    const events: CardEvent[] = [
      { at, actor: "review", op: "comment", id: "T-0002", recipients: ["owner", "qa"], note: "which one?" },
      { at, actor: "owner", op: "update", id: "T-0002", fields: ["target", "acceptance"] },
      { at, actor: "owner", op: "update", id: "T-0002", fields: ["title"] },
      { at, actor: "director", op: "create", id: "T-0003", to: "open", note: "found it" },
    ];
    const ping: Notice = { at, kind: "owner-ping", title: "review on T-0002", text: "Title: which one?" };
    expect(buildActivity({ events, envs: [], schedules: [], notices: [ping] }, 10).map((i) => [i.actor, i.action, i.detail, i.tone])).toEqual([
      ["review", "commented to you, qa", "which one?", "warn"],
      ["owner", "edited 2 fields", "target, acceptance", "info"],
      ["owner", "edited title", undefined, "info"],
      ["director", "filed as open", "found it", "info"],
    ]);
  });

  test("groups by subject, newest subject first, repeats folded", () => {
    const event = (second: number, id: string, actor: string, op: CardEvent["op"] = "comment"): CardEvent => ({ at: `2026-12-01T10:00:0${second}Z`, actor, op, id, from: "open", to: "done" });
    const events = [event(5, "T-1", "qa"), event(4, "T-2", "qa"), event(3, "T-1", "qa"), event(2, "T-1", "review", "move"), event(1, "T-1", "qa")];
    const groups = groupActivity(buildActivity({ events, envs: [], schedules: [], notices: [] }, 10));
    expect(groups.map((g) => [g.latest.ref, g.lines.map((l) => [l.item.actor, l.count])])).toEqual([
      ["T-1", [["qa", 2], ["review", 1], ["qa", 1]]],
      ["T-2", [["qa", 1]]],
    ]);
  });

  test("card event text", () => {
    expect(cardEventText(move)).toBe("move open → handed-off — why");
    expect(cardEventText({ at: "", actor: "owner", op: "comment", id: "T-1", recipients: ["review", "owner"] })).toBe("comment → review, owner");
  });
});
