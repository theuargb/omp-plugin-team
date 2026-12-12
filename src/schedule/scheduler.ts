// Scheduled role runs. On each due fire: a live session of the role gets the prompt as a wake-up; otherwise the role's
// own omp session runs it headless (deps.launch). One run per schedule at a time; state survives hub restarts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CompiledConfig, ScheduleDef } from "../config/schema.ts";
import { HttpError } from "../hub/errors.ts";
import { isoNow } from "../shared/time.ts";
import { nextFire } from "./cron.ts";

export type RunOutcome = "delivered" | "started" | "ok" | "failed" | "ended" | "skipped";

export interface RunRecord {
  at: string;
  outcome: RunOutcome;
  detail: string;
  exitCode?: number;
  log?: string;
  endedAt?: string;
  trigger: "schedule" | "manual";
}

export interface ScheduleState {
  lastFire?: string;
  running?: { pid: number; since: string; log: string; trigger: RunRecord["trigger"] };
  last?: RunRecord;
}

export interface SchedulerDeps {
  now(): Date;
  /** Hands the prompt to a live session of the role; its label, or undefined when none runs. */
  deliver(role: string, content: string): string | undefined;
  /** Starts a headless run writing to `log`; throws Error(message) when it cannot start. */
  launch(def: ScheduleDef, prompt: string, log: string): { pid: number; exited: Promise<number> };
  notify(title: string, text: string): void;
  changed(): void;
  isAlive(pid: number): boolean;
}

export interface ScheduleView {
  id: string;
  role: string;
  cron: string;
  prompt: string;
  enabled: boolean;
  next: string | null;
  lastFire?: string;
  running?: ScheduleState["running"];
  last?: RunRecord;
}

/** A fire this late counts as missed (catchUp decides). */
const MISSED_MS = 5 * 60_000;
const ENDED = "exit status unknown (the hub restarted during the run)";

const pad = (n: number) => String(n).padStart(2, "0");
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fileStamp = (d: Date) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

export class Scheduler {
  private states: Record<string, ScheduleState> = {};
  /** Schedule ids whose run this process launched; their end arrives through `exited`. */
  private spawned = new Set<string>();

  constructor(
    private readonly deps: SchedulerDeps,
    private readonly files: { state?: string; runs: string },
  ) {
    if (files.state && existsSync(files.state)) {
      try {
        const raw = JSON.parse(readFileSync(files.state, "utf8")) as unknown;
        if (raw && typeof raw === "object" && !Array.isArray(raw)) this.states = raw as Record<string, ScheduleState>;
      } catch {
        this.states = {};
      }
    }
    for (const st of Object.values(this.states)) this.reapOrphan(st);
  }

  private state(id: string): ScheduleState {
    this.states[id] ??= {};
    return this.states[id];
  }

  /** A run from an earlier hub process whose omp is gone. */
  private reapOrphan(st: ScheduleState): boolean {
    if (!st.running || this.deps.isAlive(st.running.pid)) return false;
    const { log, trigger } = st.running;
    st.running = undefined;
    st.last = { at: isoNow(), outcome: "ended", detail: ENDED, log, endedAt: isoNow(), trigger };
    return true;
  }

  private save(): void {
    if (this.files.state) writeFileSync(this.files.state, JSON.stringify(this.states, null, 1) + "\n");
  }

  private commit(): void {
    this.save();
    this.deps.changed();
  }

  tick(config: CompiledConfig): void {
    const now = this.deps.now();
    let dirty = false;
    for (const def of config.schedules.values()) {
      const st = this.state(def.id);
      if (!this.spawned.has(def.id) && this.reapOrphan(st)) dirty = true;
      if (!def.enabled) continue;
      if (!st.lastFire) {
        st.lastFire = now.toISOString();
        dirty = true;
        continue;
      }
      const due = nextFire(def.cron, new Date(st.lastFire));
      if (due > now) continue;
      if (now.getTime() - due.getTime() > MISSED_MS && !def.catchUp) {
        st.last = { at: isoNow(), outcome: "skipped", detail: `missed at ${local(due)} while no hub ran (catchUp off)`, trigger: "schedule" };
      } else this.fire(def, "schedule");
      st.lastFire = now.toISOString();
      dirty = true;
    }
    if (dirty) this.commit();
  }

  runNow(config: CompiledConfig, id: string): RunRecord {
    const def = config.schedules.get(id);
    if (!def) throw new HttpError(404, `team: no schedule ${id}`);
    const record = this.fire(def, "manual");
    this.commit();
    return record;
  }

  private fire(def: ScheduleDef, trigger: RunRecord["trigger"]): RunRecord {
    const st = this.state(def.id);
    const now = this.deps.now();
    const at = isoNow();
    const record = (r: Omit<RunRecord, "at" | "trigger">): RunRecord => {
      st.last = { at, trigger, ...r };
      return st.last;
    };
    if (st.running) {
      const detail = `previous run (pid ${st.running.pid}) still going`;
      this.deps.notify(`schedule ${def.id}`, `skipped, ${detail}`);
      return record({ outcome: "skipped", detail });
    }
    const prompt =
      `[schedule ${def.id}] ${def.prompt}\n` +
      `(${trigger === "manual" ? "Started from the board/CLI" : "Scheduled run"} ${local(now)}; started by the omp-team hub.)`;
    const label = this.deps.deliver(def.role, prompt);
    if (label) return record({ outcome: "delivered", detail: `delivered to ${label}` });
    mkdirSync(this.files.runs, { recursive: true });
    const log = join(this.files.runs, `${def.id}-${fileStamp(now)}.log`);
    let run: { pid: number; exited: Promise<number> };
    try {
      run = this.deps.launch(def, prompt, log);
    } catch (error) {
      const message = (error as Error).message;
      this.deps.notify(`schedule ${def.id}`, `skipped: ${message}`);
      return record({ outcome: "skipped", detail: message });
    }
    st.running = { pid: run.pid, since: at, log, trigger };
    this.spawned.add(def.id);
    void run.exited.then((code) => {
      this.spawned.delete(def.id);
      st.running = undefined;
      st.last = { at, trigger, outcome: code === 0 ? "ok" : "failed", exitCode: code, endedAt: isoNow(), log, detail: `exit ${code}` };
      if (code !== 0) this.deps.notify(`schedule ${def.id}`, `run failed (exit ${code}); log ${log}`);
      this.commit();
    });
    return record({ outcome: "started", detail: `headless run pid ${run.pid}`, log });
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
        next: def.enabled ? nextFire(def.cron, now).toISOString() : null,
        lastFire: st.lastFire,
        running: st.running,
        last: st.last,
      };
    });
  }

  logTail(id: string, lines = 200): { file: string; text: string } {
    const st = this.states[id];
    const file = st?.running?.log ?? st?.last?.log;
    if (!file) throw new HttpError(404, `team: no run log for ${id}`);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    return { file, text: text.split("\n").slice(-lines).join("\n") };
  }
}
