// Scheduled role runs. Each due fire is a wake-up envelope in the role's inbox; with no live session of the role,
// `whenStopped` either starts one (deps.start, like the board's Start) or skips the run. A run is tracked from queued
// through taken (a session acked the envelope) to done (that session's turn ended). One run per schedule at a time;
// state survives hub restarts.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { CompiledConfig, ScheduleDef } from "../config/schema.ts";
import { HttpError } from "../hub/errors.ts";
import { isoNow } from "../shared/time.ts";
import { nextFire } from "./cron.ts";

export type RunOutcome = "queued" | "taken" | "done" | "ended" | "skipped";

export interface RunRecord {
  /** Fire time. */
  at: string;
  trigger: "schedule" | "manual";
  outcome: RunOutcome;
  detail: string;
  /** Inbox item id of the envelope; unset while the role's session is starting and on skips. */
  item?: string;
  /** Session that took the envelope. */
  by?: { role: string; instance: number; label: string };
  takenAt?: string;
  endedAt?: string;
}

export interface ScheduleState {
  lastFire?: string;
  /** The run in flight: queued (envelope waiting) or taken (a session has it). */
  current?: RunRecord;
  /** The latest concluded run: done, ended or skipped. */
  last?: RunRecord;
}

export interface SchedulerDeps {
  now(): Date;
  /** Labels of the role's live sessions (empty = stopped). */
  liveLabels(role: string): string[];
  isLive(role: string, instance: number): boolean;
  /** Queues `content` as a wake-up for any session of the role; returns the inbox item id. */
  enqueue(role: string, content: string): string;
  /** Opens a session of the role like the board's Start; resolves to its detail line, rejects with the reason. */
  start(role: string): Promise<string>;
  notify(title: string, text: string): void;
  changed(): void;
}

export interface ScheduleView {
  id: string;
  role: string;
  cron: string;
  prompt: string;
  enabled: boolean;
  whenStopped: "start" | "skip";
  next: string | null;
  lastFire?: string;
  current?: RunRecord;
  last?: RunRecord;
}

/** A fire this late counts as missed (catchUp decides). */
const MISSED_MS = 5 * 60_000;
/** After a hub (re)start, sessions get this long to re-register before a taken run counts as abandoned. */
const REJOIN_MS = 120_000;

const pad = (n: number) => String(n).padStart(2, "0");
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

export class Scheduler {
  private states: Record<string, ScheduleState> = {};
  private readonly bootAt: number;

  constructor(
    private readonly deps: SchedulerDeps,
    private readonly stateFile?: string,
  ) {
    this.bootAt = deps.now().getTime();
    if (!stateFile || !existsSync(stateFile)) return;
    try {
      const raw = JSON.parse(readFileSync(stateFile, "utf8")) as unknown;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
      for (const [id, st] of Object.entries(raw as Record<string, ScheduleState>)) {
        this.states[id] = { lastFire: st.lastFire, current: st.current, last: st.last };
      }
    } catch {
      this.states = {};
    }
  }

  private state(id: string): ScheduleState {
    this.states[id] ??= {};
    return this.states[id];
  }

  private commit(): void {
    if (this.stateFile) writeFileSync(this.stateFile, JSON.stringify(this.states, null, 1) + "\n");
    this.deps.changed();
  }

  /** Moves the run in flight to `last`. */
  private conclude(st: ScheduleState, outcome: "done" | "ended", detail: string): void {
    st.last = { ...st.current!, outcome, detail, endedAt: isoNow() };
    st.current = undefined;
  }

  tick(config: CompiledConfig): void {
    const now = this.deps.now();
    let dirty = false;
    for (const def of config.schedules.values()) {
      const st = this.state(def.id);
      const by = st.current?.outcome === "taken" ? st.current.by : undefined;
      if (by && now.getTime() - this.bootAt > REJOIN_MS && !this.deps.isLive(by.role, by.instance)) {
        const detail = `${by.label} closed before its turn ended`;
        this.conclude(st, "ended", detail);
        this.deps.notify(`schedule ${def.id}`, detail);
        dirty = true;
      }
      if (!def.enabled) continue;
      if (!st.lastFire) {
        st.lastFire = now.toISOString();
        dirty = true;
        continue;
      }
      const due = nextFire(def.cron, new Date(st.lastFire));
      if (due > now) continue;
      st.lastFire = now.toISOString();
      dirty = true;
      if (now.getTime() - due.getTime() > MISSED_MS && !def.catchUp) {
        st.last = { at: isoNow(), outcome: "skipped", detail: `missed at ${local(due)} while no hub ran (catchUp off)`, trigger: "schedule" };
      } else void this.fire(def, "schedule");
    }
    if (dirty) this.commit();
  }

  async runNow(config: CompiledConfig, id: string): Promise<RunRecord> {
    const def = config.schedules.get(id);
    if (!def) throw new HttpError(404, `team: no schedule ${id}`);
    return this.fire(def, "manual");
  }

  /** Every state change before the start await is synchronous, so `tick` fires without awaiting. */
  private async fire(def: ScheduleDef, trigger: RunRecord["trigger"]): Promise<RunRecord> {
    const st = this.state(def.id);
    const now = this.deps.now();
    const at = isoNow();
    /** `notice` set: the owner is told (a skip they did not choose). */
    const skip = (detail: string, notice?: string): RunRecord => {
      st.last = { at, trigger, outcome: "skipped", detail };
      if (notice) this.deps.notify(`schedule ${def.id}`, notice);
      this.commit();
      return st.last;
    };
    if (st.current) {
      const c = st.current;
      const detail = c.outcome === "taken" ? `previous run still in ${c.by!.label}` : `previous run still queued for ${def.role}`;
      return skip(detail, `skipped, ${detail}`);
    }
    const prompt =
      `[schedule ${def.id}] ${def.prompt}\n` +
      `(${trigger === "manual" ? "Started from the board/CLI" : "Scheduled run"} ${local(now)}; started by the omp-team hub.)`;
    const labels = this.deps.liveLabels(def.role);
    if (labels.length) {
      const item = this.deps.enqueue(def.role, prompt);
      st.current = { at, trigger, outcome: "queued", item, detail: `queued for ${def.role} (live: ${labels.join(", ")})` };
      this.commit();
      return st.current;
    }
    if (def.whenStopped === "skip") return skip(`${def.role} not running (whenStopped: skip)`);
    const run: RunRecord = { at, trigger, outcome: "queued", detail: `starting ${def.role}` };
    st.current = run;
    this.commit();
    let started: string;
    try {
      started = await this.deps.start(def.role);
    } catch (error) {
      st.current = undefined;
      const detail = `could not start ${def.role}: ${(error as Error).message}`;
      return skip(detail, `skipped: ${detail}`);
    }
    // Started before enqueueing: a failed start leaves no stale envelope for a later manual Start.
    run.item = this.deps.enqueue(def.role, prompt);
    run.detail = `queued for ${def.role}; ${started}`;
    this.commit();
    return run;
  }

  /** A session acked inbox items: runs whose envelope is among them are taken by it. */
  taken(ids: string[], role: string, instance: number, label: string): void {
    let dirty = false;
    for (const st of Object.values(this.states)) {
      const c = st.current;
      if (!c?.item || !ids.includes(c.item)) continue;
      Object.assign(c, { outcome: "taken", by: { role, instance, label }, takenAt: isoNow(), detail: `taken by ${label}` });
      dirty = true;
    }
    if (dirty) this.commit();
  }

  /** A session's turn ended: runs it took are done. */
  idle(role: string, instance: number): void {
    let dirty = false;
    for (const st of Object.values(this.states)) {
      const by = st.current?.outcome === "taken" ? st.current.by : undefined;
      if (by?.role !== role || by.instance !== instance) continue;
      this.conclude(st, "done", `${by.label} finished its turn`);
      dirty = true;
    }
    if (dirty) this.commit();
  }

  list(config: CompiledConfig): ScheduleView[] {
    const now = this.deps.now();
    return [...config.schedules.values()].map((def) => {
      const st = this.states[def.id] ?? {};
      return {
        id: def.id,
        role: def.role,
        cron: def.cronText,
        prompt: def.prompt,
        enabled: def.enabled,
        whenStopped: def.whenStopped,
        next: def.enabled ? nextFire(def.cron, now).toISOString() : null,
        lastFire: st.lastFire,
        current: st.current,
        last: st.last,
      };
    });
  }
}
