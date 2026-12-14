// The activity feed: card events, env results, schedule runs and owner notices merged newest first.
import { describe, expect, test } from "bun:test";
import type { EnvView } from "../src/env/types.ts";
import type { CardEvent } from "../src/hub/events.ts";
import type { Notice } from "../src/hub/notify.ts";
import type { ScheduleView } from "../src/schedule/scheduler.ts";
import { buildActivity, cardEventText } from "../src/shared/activity.ts";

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
    expect(items[1]).toMatchObject({ actor: "owner", text: "dev start: started", tone: "ok", ref: "dev" });
    expect(items[2]).toMatchObject({ actor: "qa", text: "nightly done: qa finished its turn", tone: "ok", ref: "nightly" });
    expect(buildActivity(src, 2).map((i) => i.kind)).toEqual(["card", "env"]);
  });

  test("env and schedule notices are dropped; owner pings stay", () => {
    const items = buildActivity({ events: [], envs: [], schedules: [], notices }, 10);
    expect(items).toEqual([{ kind: "notice", at: "2026-12-01T10:00:01Z", actor: "hub", text: "T-0002: needs you", tone: "info" }]);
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
    expect(items.map((i) => [i.at, i.actor, i.text, i.tone])).toEqual([
      ["2026-12-01T10:00:07Z", "qa#2", "nightly taken: taken by qa#2", "ok"],
      ["2026-12-01T10:00:02Z", "qa", "nightly done: qa finished its turn", "ok"],
    ]);
  });

  test("a failed env op is a failure", () => {
    const items = buildActivity({ events: [], envs: [env([{ at: "2026-12-01T10:00:03Z", action: "run", target: "seed", by: ["qa#1"], state: "failed", result: "exit 1" }])], schedules: [], notices: [] }, 10);
    expect(items[0]).toMatchObject({ tone: "fail", text: "dev run seed: exit 1" });
  });

  test("card event text", () => {
    expect(cardEventText(move)).toBe("move open → handed-off — why");
    expect(cardEventText({ at: "", actor: "owner", op: "comment", id: "T-1", recipients: ["review", "owner"] })).toBe("comment → review, owner");
  });
});
