// Environment supervisor: services and tasks of team environments, per-role access, holds, a per-copy op queue and
// async [env] results. Services run as process groups that outlive the hub; state.json lets a restarted hub adopt them.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { OWNER } from "../config/load.ts";
import type { CompiledConfig, EnvDef } from "../config/schema.ts";
import { HttpError } from "../hub/errors.ts";
import { acquire, specsFor } from "../locks/locks.ts";
import { type CopyDef, envCopies, slotNameOf } from "./copies.ts";
import { hhmm, names } from "./format.ts";
import { killGroup, runCommand, spawnGroup, tail } from "./process.ts";
import { expand, type TemplateVars } from "./template.ts";
import type {
  EnvActionResponse,
  EnvActor,
  EnvHold,
  EnvOp,
  EnvRequest,
  EnvRequester,
  EnvSource,
  EnvView,
  ServiceState,
} from "./types.ts";

export type { EnvView } from "./types.ts";

export interface EnvDeps {
  root: string;
  config(): CompiledConfig | undefined;
  /** Queues `[env] …` text into a role instance's inbox. */
  deliver(to: { role: string; instance: number }, content: string): void;
  notify(title: string, text: string): void;
  changed(): void;
  isAlive(pid: number): boolean;
  /** Does the role instance have a live session? */
  live(role: string, instance: number): boolean;
  /** Absolute path of a checkout label (`main`, `implementer#2`); throws HttpError. */
  checkoutPath(label: string): string;
  now(): Date;
  /** Ready-probe interval (default 2000). */
  pollMs?: number;
  /** SIGTERM → SIGKILL grace (default 30000). */
  stopGraceMs?: number;
  /** How long an op waits for its locks (default 2 h). */
  lockWaitMs?: number;
}

interface CopyState {
  services: Record<string, ServiceState>;
  source?: EnvSource;
  hold?: EnvHold;
  /** Queued, waiting and running ops. */
  queue: EnvOp[];
}

class OpFailure extends Error {
  constructor(
    message: string,
    readonly logFile?: string,
  ) {
    super(message);
  }
}

const RECENT = 20;
const HOUR_MS = 3_600_000;
const CHECK_EVERY_MS = 30_000;
const GONE_MS = 120_000;
const ALL_ACTIONS = ["start", "stop", "restart", "run", "hold", "release"] as const;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const shortId = (id: string) => id.slice(0, 8);
const labels = (op: EnvOp) => names(op.requesters);
const target = (op: EnvOp) => op.service ?? op.task;
const has = (list: { label: string }[], label: string) => list.some((r) => r.label === label);
const minutes = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} min`;

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`;
}

/** Commit and dirtiness of a checkout; a non-git directory yields `-` / clean. */
function gitSource(label: string, checkout: string): EnvSource {
  const git = (...args: string[]) => spawnSync("git", ["-C", checkout, ...args], { encoding: "utf8" });
  const head = git("rev-parse", "--short", "HEAD");
  if (head.status !== 0) return { label, checkout, commit: "-", dirty: false };
  const status = git("status", "--porcelain", "--untracked-files=no");
  return { label, checkout, commit: head.stdout.trim(), dirty: status.status === 0 && status.stdout.trim() !== "" };
}

export class Environments {
  private readonly states = new Map<string, CopyState>();
  private readonly recent = new Map<string, EnvOp[]>();
  private readonly exits = new Map<number, number>();
  private readonly waiters = new Map<string, (() => void)[]>();
  private readonly lastCheck = new Map<string, number>();
  /** Ops in line for their locks, by id, with what they wait for. A hold sends the op back to the queue, not out of the line. */
  private readonly inLine = new Map<string, string | undefined>();
  private readonly pollMs: number;
  private readonly graceMs: number;
  private readonly lockWaitMs: number;

  constructor(
    private readonly deps: EnvDeps,
    private readonly dir: string,
  ) {
    this.pollMs = deps.pollMs ?? 2000;
    this.graceMs = deps.stopGraceMs ?? 30_000;
    this.lockWaitMs = deps.lockWaitMs ?? 2 * HOUR_MS;
    mkdirSync(dir, { recursive: true });
    this.loadRecent();
    this.load();
  }

  // ---- persistence ----

  private get stateFile(): string {
    return join(this.dir, "state.json");
  }

  private persist(): void {
    const data: Record<string, CopyState> = {};
    for (const [name, st] of this.states) data[name] = st;
    const tmp = `${this.stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 1));
    renameSync(tmp, this.stateFile);
  }

  private touch(): void {
    this.persist();
    this.deps.changed();
  }

  private loadRecent(): void {
    const file = join(this.dir, "ops.jsonl");
    if (!existsSync(file)) return;
    for (const line of readFileSync(file, "utf8").split("\n").slice(-2000)) {
      if (!line.trim()) continue;
      try {
        const op = JSON.parse(line) as EnvOp;
        const list = this.recent.get(op.copy) ?? [];
        list.push(op);
        this.recent.set(op.copy, list.slice(-RECENT));
      } catch {
        // a torn line is skipped
      }
    }
  }

  private load(): void {
    if (!existsSync(this.stateFile)) return;
    let data: Record<string, CopyState>;
    try {
      data = JSON.parse(readFileSync(this.stateFile, "utf8"));
    } catch {
      return;
    }
    const interrupted: EnvOp[] = [];
    for (const [name, raw] of Object.entries(data)) {
      const st: CopyState = { services: raw.services ?? {}, source: raw.source, hold: raw.hold, queue: raw.queue ?? [] };
      for (const s of Object.values(st.services)) {
        const alive = s.pid !== undefined && this.deps.isAlive(s.pid);
        if (s.phase === "running" && s.pid !== undefined && !alive) {
          Object.assign(s, { phase: "failed", pid: undefined, detail: "exited while the hub was down" });
        } else if (s.phase === "starting") {
          if (s.pid !== undefined && alive) killGroup(s.pid, "SIGKILL");
          Object.assign(s, { phase: "failed", pid: undefined, detail: "hub restarted while it was starting" });
        } else if (s.phase === "stopping") {
          if (s.pid !== undefined) killGroup(s.pid, "SIGKILL");
          Object.assign(s, { phase: "stopped", pid: undefined });
        }
      }
      for (const op of st.queue) {
        if (op.state === "running") interrupted.push(op);
        else if (op.state === "waiting") this.requeue(op);
      }
      this.states.set(name, st);
    }
    for (const op of interrupted) this.finish(op, false, "hub restarted during this op; check team_env and retry");
    this.persist();
  }

  private state(copy: string): CopyState {
    let st = this.states.get(copy);
    if (!st) {
      st = { services: {}, queue: [] };
      this.states.set(copy, st);
    }
    return st;
  }

  private svc(copy: string, name: string): ServiceState {
    return this.state(copy).services[name] ?? { phase: "stopped" };
  }

  private setSvc(copy: string, name: string, s: ServiceState): void {
    this.state(copy).services[name] = s;
    this.touch();
  }

  // ---- copies and access ----

  private copies(): CopyDef[] {
    const config = this.deps.config();
    return config ? envCopies(config) : [];
  }

  private resolveCopy(name: string | undefined, actor?: EnvActor): CopyDef {
    const all = this.copies();
    const known = () => `environments: ${[...new Set(all.map((c) => c.name))].join(", ") || "none configured"}`;
    if (name === undefined) {
      const ids = new Set(all.map((c) => c.env.id));
      if (ids.size !== 1) throw new HttpError(404, `team: name the environment (${known()})`);
      name = [...ids][0];
    }
    const exact = all.find((c) => c.name === name);
    if (exact) return exact;
    const ofEnv = all.filter((c) => c.env.id === name);
    if (ofEnv.length > 0) {
      if (ofEnv[0].env.copies === "shared") return ofEnv[0];
      const slot = actor && actor.checkout !== "main" ? slotNameOf(actor.checkout) : "main";
      const own = ofEnv.find((c) => c.name === `${name}@${slot}`);
      if (own) return own;
    }
    throw new HttpError(404, `team: no environment ${name} (${known()})`);
  }

  private may(actor: EnvActor, cd: CopyDef, action: string, task?: string): boolean {
    if (actor.role === OWNER) return true;
    if (cd.owner && cd.owner.role === actor.role && cd.owner.instance === actor.instance) return true;
    const access = cd.env.access;
    const key = action === "release" ? "hold" : action;
    const set = (action === "run" && task && access.get(`run:${task}`)) || access.get(key);
    return !set || set.has(actor.role);
  }

  private allowedRoles(cd: CopyDef, action: string, task?: string): string {
    const key = action === "release" ? "hold" : action;
    const set = (action === "run" && task && cd.env.access.get(`run:${task}`)) || cd.env.access.get(key);
    return set ? [...set].join(", ") : "everyone";
  }

  private vars(cd: CopyDef, checkout: string): TemplateVars {
    return { slot: cd.slot, checkout, name: cd.name, env: cd.env.id };
  }

  private srcOf(copy: string): EnvSource {
    return this.state(copy).source ?? { label: "main", checkout: this.deps.root, commit: "-", dirty: false };
  }

  private cmdCwd(cd: CopyDef, source: EnvSource): string {
    return resolve(source.checkout, expand(cd.env.cwd, this.vars(cd, source.checkout)));
  }

  private cmdEnv(cd: CopyDef, source: EnvSource): Record<string, string | undefined> {
    const v = this.vars(cd, source.checkout);
    const env: Record<string, string | undefined> = { ...process.env };
    for (const [k, val] of Object.entries(cd.env.env)) env[k] = expand(val, v);
    Object.assign(env, {
      OMP_TEAM_ENV: cd.env.id,
      OMP_TEAM_COPY: cd.name,
      OMP_TEAM_SLOT: String(cd.slot),
      OMP_TEAM_CHECKOUT: source.checkout,
      OMP_TEAM_MAIN: this.deps.root,
    });
    delete env.OMP_TEAM_ROLE;
    delete env.OMP_TEAM_INSTANCE;
    delete env.OMP_TEAM_LOCKS;
    return env;
  }

  private logDir(copy: string): string {
    const d = join(this.dir, copy);
    mkdirSync(d, { recursive: true });
    return d;
  }

  private serviceLog = (copy: string, svc: string) => join(this.logDir(copy), `${svc}.log`);
  private taskLog = (copy: string, task: string) => join(this.logDir(copy), `task-${task}.log`);

  // ---- requests ----

  request(actor: EnvActor, input: EnvRequest): EnvActionResponse {
    const cd = this.resolveCopy(input.env, actor);
    const { action } = input;
    const st = this.state(cd.name);
    const holding = !!st.hold && has(st.hold.holders, actor.label);
    if (!(action === "release" && holding) && !this.may(actor, cd, action, input.task)) {
      throw new HttpError(403, `team: ${actor.label} may not ${action} ${cd.name} (allowed: ${this.allowedRoles(cd, action, input.task)})`);
    }
    const now = this.deps.now();
    const requester: EnvRequester = { label: actor.label, role: actor.role, instance: actor.instance };
    if (action === "hold") {
      if (st.hold && !holding) {
        throw new HttpError(409, `team: ${cd.name} is held by ${names(st.hold.holders)} since ${hhmm(st.hold.since)}: ${st.hold.reason}`);
      }
      const old = st.hold;
      const full = now.getTime() + cd.env.holdMs;
      const next = this.nextBlocked(st);
      // While others wait, a hold ends `holdMs` after it (or the turn before it) began; it never gets shorter.
      const until = old && next ? Math.min(full, Math.max(Date.parse(old.until), Date.parse(old.since) + cd.env.holdMs)) : full;
      st.hold = {
        holders: old?.holders ?? [requester],
        reason: input.reason ?? old?.reason ?? "",
        since: old?.since ?? now.toISOString(),
        until: new Date(until).toISOString(),
      };
      for (const op of st.queue) if (op.state === "waiting" && this.blocked(st, op)) this.requeue(op);
      this.touch();
      this.pump();
      const text = `held ${cd.name} until ${hhmm(st.hold.until)}`;
      return { text: until < full ? `${text}, no longer: ${labels(next!)} waits` : `${text}; others' changes queue until release` };
    }
    if (action === "release") {
      if (!st.hold) return { text: `${cd.name} is not held` };
      if (!holding && actor.role !== OWNER) {
        throw new HttpError(403, `team: ${cd.name} is held by ${names(st.hold.holders)}; only they or the owner can release it`);
      }
      const rest = actor.role === OWNER ? [] : st.hold.holders.filter((h) => h.label !== actor.label);
      const until = st.hold.until;
      if (rest.length) st.hold.holders = rest;
      else st.hold = undefined;
      this.touch();
      this.pump();
      if (rest.length) return { text: `released ${cd.name}; ${names(rest)} still has it until ${hhmm(until)}` };
      const n = st.queue.filter((o) => o.state === "queued").length;
      return { text: `released ${cd.name}; ${n} queued op(s) run now` };
    }

    // start / stop / restart / run
    if (input.service !== undefined && !cd.env.services.has(input.service)) {
      throw new HttpError(400, `team: ${cd.name} has no service ${input.service} (services: ${[...cd.env.services.keys()].join(", ")})`);
    }
    if (action === "run") {
      if (!input.task) throw new HttpError(400, `team: run needs a task (tasks: ${[...cd.env.tasks.keys()].join(", ") || "none"})`);
      if (!cd.env.tasks.has(input.task)) {
        throw new HttpError(400, `team: ${cd.name} has no task ${input.task} (tasks: ${[...cd.env.tasks.keys()].join(", ") || "none"})`);
      }
      if (input.service !== undefined) throw new HttpError(400, "team: run takes a task, not a service");
    } else if (input.task !== undefined) {
      throw new HttpError(400, `team: ${action} takes a service, not a task`);
    }
    if (action === "run" && cd.env.tasks.get(input.task!)!.services === "start" && !this.may(actor, cd, "start")) {
      throw new HttpError(
        403,
        `team: ${actor.label} may not run ${input.task}: it starts ${cd.name}'s services, and start is allowed for ${this.allowedRoles(cd, "start")}`,
      );
    }
    const own = cd.env.copies === "per-worktree" ? (cd.owner?.label ?? "main") : undefined;
    const from = input.from ?? own ?? actor.checkout;
    if (own !== undefined && from !== own) throw new HttpError(400, `team: ${cd.name} serves its own checkout`);
    if (action !== "stop") this.deps.checkoutPath(from);

    const { hold, source } = st;
    if (action === "start" && input.service === undefined && hold?.turn && source && this.serves(cd, from)) {
      const others = hold.holders.filter((h) => h.label !== actor.label);
      if (!holding) hold.holders.push(requester);
      this.touch();
      const left = minutes(Date.parse(hold.until) - now.getTime());
      return {
        text: `${cd.name} already serves ${source.label} @ ${source.commit}${source.dirty ? "+dirty" : ""}; ${others.length ? `you share it with ${names(others)}` : "it is yours"} for ${left}`,
      };
    }

    const mergeable = action === "start" || action === "restart";
    if (mergeable && !(st.hold && actor.role === OWNER)) {
      const queued = st.queue.find(
        (o) =>
          (o.state === "queued" || o.state === "waiting") &&
          (o.action === "start" || o.action === "restart") &&
          o.service === input.service &&
          o.from === from,
      );
      if (queued) {
        if (!has(queued.requesters, requester.label)) queued.requesters.push(requester);
        if (action === "restart") queued.action = "restart";
        const text = `joined ${queued.state} op ${shortId(queued.id)}: ${queued.action} ${cd.name}${queued.service ? ` ${queued.service}` : ""} from ${from}`;
        this.touch();
        // A holder that joins may be the one it waited for.
        this.pump();
        return { op: queued, text };
      }
    }
    const op: EnvOp = {
      id: crypto.randomUUID(),
      copy: cd.name,
      action: action as EnvOp["action"],
      service: input.service,
      task: input.task,
      from,
      requesters: [requester],
      waited: [],
      reason: input.reason,
      state: "queued",
      queuedAt: now.toISOString(),
    };
    st.queue.push(op);
    this.touch();
    this.pump();
    const behind = op.state === "queued" && this.blocked(st, op) ? st.hold : undefined;
    if (behind?.turn) {
      const text = `[env] ${cd.name}: ${actor.label} waits to ${op.action} ${target(op) ?? "it"} from ${op.from}. Release it when you are done.`;
      for (const h of behind.holders) if (h.label !== actor.label) this.tell(cd.name, h, text);
    }
    const pos = st.queue.filter((o) => o.state === "queued").indexOf(op) + 1;
    // A `waiting` op without progress has asked for its locks and was not told to wait.
    const where =
      op.state === "running" || (op.state === "waiting" && !op.progress)
        ? "running"
        : op.state === "waiting"
          ? "waiting for a slot; nothing is stopped until it is free,"
          : `queued (#${pos}${behind ? `, behind ${behind.turn ? "the turn of" : "hold by"} ${names(behind.holders)}: ${behind.reason}` : ""})`;
    const tgt = target(op);
    return {
      op,
      text: `op ${shortId(op.id)}: ${action} ${cd.name}${tgt ? ` ${tgt}` : ""} ${where} from ${from}; the result arrives as an [env] message`,
    };
  }

  /** Resolves when the op ends or after `ms`; a requester that got the result here gets no message. */
  async wait(opId: string, ms: number, requesterLabel: string): Promise<{ done: boolean; text: string }> {
    const ended = this.findEnded(opId);
    if (ended) return { done: true, text: ended.result ?? ended.state };
    const op = this.findLive(opId);
    if (!op) return { done: true, text: `op ${shortId(opId)} is unknown` };
    if (!op.waited.includes(requesterLabel)) op.waited.push(requesterLabel);
    const { promise, resolve } = Promise.withResolvers<void>();
    const list = this.waiters.get(opId) ?? [];
    list.push(resolve);
    this.waiters.set(opId, list);
    const timer = setTimeout(resolve, ms);
    await promise;
    clearTimeout(timer);
    const done = this.findEnded(opId);
    if (done) return { done: true, text: done.result ?? done.state };
    op.waited = op.waited.filter((l) => l !== requesterLabel);
    return { done: false, text: `still ${op.state}; the result arrives as an [env] message` };
  }

  private findLive(id: string): EnvOp | undefined {
    for (const st of this.states.values()) {
      const op = st.queue.find((o) => o.id === id);
      if (op) return op;
    }
    return undefined;
  }

  private findEnded(id: string): EnvOp | undefined {
    for (const list of this.recent.values()) {
      const op = list.find((o) => o.id === id);
      if (op) return op;
    }
    return undefined;
  }

  // ---- queue ----

  /** An op waits for every holder it is not also for; the owner's never waits. */
  private blocked(st: CopyState, op: EnvOp): boolean {
    return !!st.hold && op.requesters[0].role !== OWNER && st.hold.holders.some((h) => !has(op.requesters, h.label));
  }

  /** The first op that waits for the hold to end. */
  private nextBlocked(st: CopyState): EnvOp | undefined {
    return st.queue.find((o) => o.state !== "running" && this.blocked(st, o));
  }

  /** Is the whole copy up from this checkout? */
  private serves(cd: CopyDef, from: string): boolean {
    return this.state(cd.name).source?.label === from && cd.env.serviceOrder.every((n) => this.svc(cd.name, n).phase === "running");
  }

  private tell(copy: string, to: EnvRequester, text: string): void {
    if (to.role === OWNER) this.deps.notify(`env ${copy}`, text.replace(/^\[env\] /, ""));
    else this.deps.deliver({ role: to.role, instance: to.instance }, text);
  }

  /** After a finished op: its requesters keep the copy for a while. Returns what the result says about it. */
  private giveTurn(cd: CopyDef, op: EnvOp, ranMs: number): string {
    const st = this.state(cd.name);
    const old = st.hold;
    const { turnMs } = cd.env;
    if (!turnMs || op.action === "stop" || (old && !old.turn) || !cd.env.serviceOrder.some((n) => this.active(cd, n))) return "";
    const nowMs = this.deps.now().getTime();
    // Starts that queued meanwhile and want just what is up now share the turn.
    const joined = st.queue.filter((o) => o.state === "queued" && o.action === "start" && !o.service && this.serves(cd, o.from));
    const holders = new Map([op, ...joined].flatMap((o) => o.requesters).map((r) => [r.label, { ...r }]));
    const hold: EnvHold = {
      holders: [...holders.values()],
      reason: op.reason ?? op.action,
      since: new Date(nowMs).toISOString(),
      until: new Date(nowMs + turnMs).toISOString(),
      turn: true,
    };
    st.hold = hold;
    const next = st.queue.find((o) => o !== op && !joined.includes(o) && this.blocked(st, o));
    const dropped = old?.holders.filter((h) => !holders.has(h.label)) ?? [];
    if (old && next && dropped.length === 0) {
      // The same turn goes on: restarting again and again doesn't keep the others out, and the start itself isn't counted.
      hold.since = old.since;
      hold.until = new Date(Date.parse(old.until) + ranMs).toISOString();
    }
    for (const h of dropped) this.tell(cd.name, h, `[env] ${cd.name}: ${op.requesters[0].label} ran ${op.action} from ${op.from}; your turn is over`);
    const whose = hold.holders.length > 1 ? `for ${names(hold.holders)}` : "yours";
    const left = minutes(Date.parse(hold.until) - nowMs);
    const text = `. It is ${whose} for ${left}: release it when you are done, hold it to keep it longer${next ? `; next: ${labels(next)}` : ""}`;
    for (const o of joined) {
      o.startedAt = hold.since;
      this.finish(o, true, this.okText(cd, o, 0) + text);
    }
    return text;
  }

  private pump(): void {
    for (const [name, st] of this.states) {
      if (st.queue.some((o) => o.state === "running" || o.state === "waiting")) continue;
      const cd = this.copies().find((c) => c.name === name);
      if (!cd) continue;
      const op = st.queue.find((o) => o.state === "queued" && !this.blocked(st, o));
      if (op) void this.runOp(cd, op);
    }
  }

  private requeue(op: EnvOp): void {
    op.state = "queued";
    op.progress = undefined;
  }

  /** Takes the op's locks, then runs it: until they are granted the copy keeps serving what it served. */
  private async runOp(cd: CopyDef, op: EnvOp): Promise<void> {
    let release: (() => void) | undefined;
    try {
      const locks = this.locksOf(cd, op);
      if (locks.length > 0) {
        op.state = "waiting";
        if (this.inLine.has(op.id)) {
          op.progress = this.inLine.get(op.id);
          this.touch();
          return;
        }
        release = await this.takeLocks(cd, op, locks);
        if (!release) return;
      }
    } catch (e) {
      const src = this.srcOf(op.copy);
      const serving = cd.env.serviceOrder.some((n) => this.active(cd, n)) ? `; ${op.copy} still serves ${src.label} @ ${src.commit}` : "";
      this.finish(op, false, `${this.head(op)}: FAILED — ${e instanceof Error ? e.message : String(e)}${serving}`);
      return;
    }
    op.state = "running";
    op.startedAt = this.deps.now().toISOString();
    op.progress = undefined;
    this.touch();
    const t0 = Date.now();
    let ok = true;
    let text: string;
    try {
      await this.execute(cd, op);
      const ranMs = Date.now() - t0;
      text = this.okText(cd, op, ranMs) + this.giveTurn(cd, op, ranMs);
    } catch (e) {
      ok = false;
      const logFile = e instanceof OpFailure ? e.logFile : undefined;
      const detail = e instanceof Error ? e.message : String(e);
      const lines = logFile ? tail(logFile, 40) : "";
      text = `${this.head(op)}: FAILED — ${detail}${lines ? `\n${lines}` : ""}`;
    } finally {
      release?.();
    }
    this.finish(op, ok, text);
  }

  /** Waits in line for `locks`; undefined when the op may not run now (a hold, or it came to need more locks). */
  private async takeLocks(cd: CopyDef, op: EnvOp, locks: string[]): Promise<(() => void) | undefined> {
    this.inLine.set(op.id, undefined);
    let release: () => void;
    try {
      const tgt = target(op);
      release = await acquire(
        specsFor(this.deps.config()!, this.deps.root, locks),
        { label: `env ${cd.name} (${op.requesters[0].label})`, command: `${op.action}${tgt ? ` ${tgt}` : ""} from ${op.from}`, root: this.deps.root },
        {
          waitMs: this.lockWaitMs,
          onWait: (text) => {
            this.inLine.set(op.id, text);
            op.progress = text;
            this.touch();
          },
          held: new Set(),
        },
      );
    } catch (e) {
      if (op.state !== "waiting") return undefined;
      throw e;
    } finally {
      this.inLine.delete(op.id);
    }
    const mine = op.state === "waiting" && this.findLive(op.id) !== undefined;
    if (mine && this.locksOf(cd, op).every((name) => locks.includes(name))) return release;
    release();
    if (mine) {
      this.requeue(op);
      this.pump();
    }
    return undefined;
  }

  private active(cd: CopyDef, service: string): boolean {
    return ["running", "starting"].includes(this.svc(cd.name, service).phase);
  }

  /** Resources the op needs as the copy stands now: the locks of its tasks and of the services it will start. */
  private locksOf(cd: CopyDef, op: EnvOp): string[] {
    const { env } = cd;
    if (op.action === "stop") return [];
    const active = env.serviceOrder.filter((n) => this.active(cd, n));
    const source = this.state(cd.name).source;
    const switching = active.length > 0 && source !== undefined && source.label !== op.from;
    const missing = (names: string[]) => names.filter((n) => switching || this.svc(cd.name, n).phase !== "running");
    const deps = op.service ? this.closure(env, op.service, "deps") : env.serviceOrder;
    const locks: (string | undefined)[] = [];
    let starts: string[];
    if (op.action === "run") {
      const { name, services } = env.tasks.get(op.task!)!;
      for (const n of this.taskOrder(env, name)) locks.push(env.tasks.get(n)!.lock);
      starts = services === "start" ? missing(env.serviceOrder) : services === "restart" ? active : [];
    } else {
      starts = missing(deps);
      if (op.action === "restart") starts.push(...(op.service ? this.closure(env, op.service, "dependents") : env.serviceOrder));
    }
    for (const n of starts) locks.push(env.services.get(n)!.startLock);
    return [...new Set(locks.filter((name) => name !== undefined))];
  }

  private head(op: EnvOp): string {
    const tgt = target(op);
    return `${op.copy} ${op.action}${tgt ? ` ${tgt}` : ""} for ${labels(op)}`;
  }

  private okText(cd: CopyDef, op: EnvOp, ms: number): string {
    if (op.action === "stop") return `${this.head(op)}: STOPPED`;
    const waitedMs = Date.parse(op.startedAt!) - Date.parse(op.queuedAt);
    const waited = waitedMs >= 1000 ? `, waited ${fmtDuration(waitedMs)}` : "";
    if (op.action === "run") return `${this.head(op)}: DONE (exit 0, ${fmtDuration(ms)}${waited})`;
    const src = this.srcOf(op.copy);
    const url = cd.env.url ? expand(cd.env.url, this.vars(cd, src.checkout)) : cd.name;
    return `${this.head(op)}: READY — ${url} serves ${src.label} @ ${src.commit}${src.dirty ? "+dirty" : ""} (started in ${fmtDuration(ms)}${waited})`;
  }

  /** Ends an op: records it, tells the requesters, and lets the next queued op run. */
  private finish(op: EnvOp, ok: boolean, text: string): void {
    const st = this.state(op.copy);
    st.queue = st.queue.filter((o) => o.id !== op.id);
    op.state = ok ? "done" : "failed";
    op.endedAt = this.deps.now().toISOString();
    op.result = text;
    op.progress = undefined;
    const list = this.recent.get(op.copy) ?? [];
    list.push(op);
    this.recent.set(op.copy, list.slice(-RECENT));
    try {
      appendFileSync(join(this.dir, "ops.jsonl"), `${JSON.stringify(op)}\n`);
    } catch {
      // history is best effort
    }
    for (const r of op.requesters) {
      if (r.role === OWNER || op.waited.includes(r.label)) continue;
      this.deps.deliver({ role: r.role, instance: r.instance }, `[env] ${text}`);
    }
    if (!ok && op.requesters.some((r) => r.role === OWNER)) this.deps.notify(`env ${op.copy}`, text.split("\n")[0]);
    for (const w of this.waiters.get(op.id) ?? []) w();
    this.waiters.delete(op.id);
    this.touch();
    this.pump();
  }

  // ---- op execution ----

  private async execute(cd: CopyDef, op: EnvOp): Promise<void> {
    const env = cd.env;
    if (op.action === "stop") {
      const names = op.service ? this.closure(env, op.service, "dependents") : env.serviceOrder;
      for (const n of [...names].reverse()) await this.stopService(cd, n);
      return;
    }
    const source = gitSource(op.from, this.deps.checkoutPath(op.from));
    if (op.action === "run") return this.executeTask(cd, op, source);

    if (op.action === "restart") {
      const stopSet = op.service ? this.closure(env, op.service, "dependents") : env.serviceOrder;
      for (const n of [...stopSet].reverse()) await this.stopService(cd, n);
      const startSet = new Set(stopSet);
      if (op.service) for (const n of this.closure(env, op.service, "deps")) startSet.add(n);
      await this.startAll(cd, op, source, env.serviceOrder.filter((n) => startSet.has(n)));
      return;
    }
    const targets = op.service ? this.closure(env, op.service, "deps") : env.serviceOrder;
    await this.startAll(cd, op, source, targets);
  }

  private async startAll(cd: CopyDef, op: EnvOp, source: EnvSource, names: string[]): Promise<void> {
    const st = this.state(cd.name);
    if (st.source && st.source.checkout !== source.checkout && cd.env.serviceOrder.some((n) => this.active(cd, n))) {
      for (const n of [...cd.env.serviceOrder].reverse()) await this.stopService(cd, n);
    }
    const todo = names.filter((n) => this.svc(cd.name, n).phase !== "running");
    if (todo.length === 0) return;
    st.source = source;
    this.touch();
    for (const n of todo) await this.startService(cd, n, source);
  }

  /** Service names in start order: `deps` = the service and its transitive dependencies, `dependents` = it and what needs it. */
  private closure(env: EnvDef, service: string, kind: "deps" | "dependents"): string[] {
    const set = new Set<string>([service]);
    const walk = (n: string) => {
      const next = kind === "deps" ? env.services.get(n)!.dependsOn : [...env.services.values()].filter((s) => s.dependsOn.includes(n)).map((s) => s.name);
      for (const m of next) {
        if (!set.has(m)) {
          set.add(m);
          walk(m);
        }
      }
    };
    walk(service);
    return env.serviceOrder.filter((n) => set.has(n));
  }

  /** The task after the tasks it depends on. */
  private taskOrder(env: EnvDef, task: string): string[] {
    const order: string[] = [];
    const visit = (n: string) => {
      if (order.includes(n)) return;
      for (const d of env.tasks.get(n)!.dependsOn) visit(d);
      order.push(n);
    };
    visit(task);
    return order;
  }

  private async executeTask(cd: CopyDef, op: EnvOp, source: EnvSource): Promise<void> {
    const env = cd.env;
    const task = env.tasks.get(op.task!)!;
    let remembered: string[] = [];
    if (task.services === "stop" || task.services === "restart") {
      remembered = env.serviceOrder.filter((n) => this.active(cd, n));
      for (const n of [...env.serviceOrder].reverse()) await this.stopService(cd, n);
    }
    if (task.services === "start") await this.startAll(cd, op, source, env.serviceOrder);
    for (const name of this.taskOrder(env, task.name)) {
      const t = env.tasks.get(name)!;
      const log = this.taskLog(cd.name, name);
      writeFileSync(log, "");
      const { code } = await runCommand(expand(t.command, this.vars(cd, source.checkout)), {
        cwd: this.cmdCwd(cd, source),
        env: this.cmdEnv(cd, source),
        log,
        timeoutMs: t.timeoutMs,
      });
      if (code === 124) throw new OpFailure(`task ${name} timed out after ${fmtDuration(t.timeoutMs)}`, log);
      if (code !== 0) throw new OpFailure(`task ${name} exited ${code}`, log);
    }
    if (task.services === "restart" && remembered.length > 0) {
      const st = this.state(cd.name);
      st.source = source;
      this.touch();
      for (const n of remembered) await this.startService(cd, n, source);
    }
  }

  private async probe(cmd: string, cd: CopyDef, source: EnvSource): Promise<boolean> {
    const { code } = await runCommand(expand(cmd, this.vars(cd, source.checkout)), {
      cwd: this.cmdCwd(cd, source),
      env: this.cmdEnv(cd, source),
      log: "/dev/null",
      timeoutMs: 10_000,
    });
    return code === 0;
  }

  /** Spawns the service and waits until it is ready; the op holds its `startLock` already. */
  private async startService(cd: CopyDef, name: string, source: EnvSource): Promise<void> {
    const def = cd.env.services.get(name)!;
    const log = this.serviceLog(cd.name, name);
    if (existsSync(log)) renameSync(log, `${log}.1`);
    const since = this.deps.now().toISOString();
    const fail = (detail: string, exitCode?: number): OpFailure => {
      this.setSvc(cd.name, name, { phase: "failed", since: this.deps.now().toISOString(), exitCode, detail });
      return new OpFailure(`${name} ${detail}`, log);
    };
    const cwd = this.cmdCwd(cd, source);
    const env = this.cmdEnv(cd, source);
    const start = expand(def.start, this.vars(cd, source.checkout));
    let pid: number | undefined;
    if (def.detached) {
      this.setSvc(cd.name, name, { phase: "starting", since });
      const { code } = await runCommand(start, { cwd, env, log, timeoutMs: def.readyTimeoutMs });
      if (code !== 0) throw fail(`start exited ${code}`, code);
    } else {
      const spawned = spawnGroup(start, { cwd, env, log });
      pid = spawned.pid;
      this.setSvc(cd.name, name, { phase: "starting", pid, since });
      void spawned.exited.then((code) => {
        this.exits.set(spawned.pid, code);
        try {
          this.onExit(cd, name, spawned.pid, code);
        } catch {
          // the exit watch must never reject
        }
      });
    }
    const probeCmd = def.ready ?? (def.detached ? def.check : undefined);
    if (probeCmd) {
      const deadline = Date.now() + def.readyTimeoutMs;
      for (;;) {
        const exited = pid !== undefined ? this.exits.get(pid) : undefined;
        if (exited !== undefined) throw fail(`exited ${exited} before ready`, exited);
        const ok = await this.probe(probeCmd, cd, source);
        const exitedNow = pid !== undefined ? this.exits.get(pid) : undefined;
        if (exitedNow !== undefined) throw fail(`exited ${exitedNow} before ready`, exitedNow);
        if (ok) break;
        if (Date.now() >= deadline) {
          if (pid !== undefined) killGroup(pid, "SIGKILL");
          throw fail(`not ready after ${fmtDuration(def.readyTimeoutMs)}`);
        }
        await sleep(this.pollMs);
      }
    }
    this.setSvc(cd.name, name, { phase: "running", pid, since: this.deps.now().toISOString() });
  }

  private async stopService(cd: CopyDef, name: string): Promise<void> {
    const def = cd.env.services.get(name)!;
    const cur = this.svc(cd.name, name);
    if (cur.phase === "stopped") return;
    const { pid } = cur;
    this.setSvc(cd.name, name, { phase: "stopping", pid, since: this.deps.now().toISOString() });
    if (def.stop && (cur.phase !== "failed" || def.detached)) {
      const source = this.srcOf(cd.name);
      await runCommand(expand(def.stop, this.vars(cd, source.checkout)), {
        cwd: this.cmdCwd(cd, source),
        env: this.cmdEnv(cd, source),
        log: this.serviceLog(cd.name, name),
        timeoutMs: 120_000,
      });
    }
    if (pid !== undefined) {
      killGroup(pid, "SIGTERM");
      const until = Date.now() + this.graceMs;
      while (this.deps.isAlive(pid) && Date.now() < until) await sleep(25);
      killGroup(pid, "SIGKILL");
    }
    this.setSvc(cd.name, name, { phase: "stopped", since: this.deps.now().toISOString() });
  }

  /** The exit watch of a service this process spawned. */
  private onExit(cd: CopyDef, name: string, pid: number, code: number): void {
    const s = this.svc(cd.name, name);
    if (s.phase === "running" && s.pid === pid) this.unexpected(cd.name, name, code, `exited ${code}`);
  }

  private unexpected(copy: string, name: string, code: number | undefined, detail: string): void {
    this.setSvc(copy, name, { phase: "failed", since: this.deps.now().toISOString(), exitCode: code, detail });
    this.deps.notify(`env ${copy}`, `${name} ${detail}`);
    const hold = this.state(copy).hold;
    const holders = hold?.holders.filter((h) => h.role !== OWNER) ?? [];
    if (holders.length) {
      const lines = tail(this.serviceLog(copy, name), 20);
      for (const h of holders) this.tell(copy, h, `[env] ${copy}: ${name} ${detail} unexpectedly${lines ? `\n${lines}` : ""}`);
    }
  }

  // ---- supervision ----

  async tick(): Promise<void> {
    const config = this.deps.config();
    if (!config) return;
    const copies = this.copies();
    let moved = false;
    const nowMs = this.deps.now().getTime();

    for (const [name, st] of [...this.states]) {
      const cd = copies.find((c) => c.name === name);
      if (!cd) {
        // The config dropped this copy: take its processes down.
        const pids = Object.values(st.services).flatMap((s) => (s.pid !== undefined ? [s.pid] : []));
        for (const pid of pids) {
          killGroup(pid, "SIGTERM");
          setTimeout(() => killGroup(pid, "SIGKILL"), this.graceMs).unref();
        }
        this.states.delete(name);
        this.deps.notify("env", `${name} is no longer configured${pids.length ? "; its processes were stopped" : ""}`);
        moved = true;
        continue;
      }
      for (const [svcName, s] of Object.entries(st.services)) {
        if (s.phase !== "running") continue;
        const def = cd.env.services.get(svcName);
        if (s.pid !== undefined) {
          if (!this.deps.isAlive(s.pid)) {
            const code = this.exits.get(s.pid);
            this.unexpected(name, svcName, code, code !== undefined ? `exited ${code}` : "exited");
            moved = true;
          }
        } else if (def?.detached && def.check) {
          const key = `${name}/${svcName}`;
          if (nowMs - (this.lastCheck.get(key) ?? 0) < CHECK_EVERY_MS) continue;
          this.lastCheck.set(key, nowMs);
          const source = this.srcOf(name);
          const { code } = await runCommand(expand(def.check, this.vars(cd, source.checkout)), {
            cwd: this.cmdCwd(cd, source),
            env: this.cmdEnv(cd, source),
            log: "/dev/null",
            timeoutMs: 10_000,
          });
          if (code !== 0) {
            this.unexpected(name, svcName, code, `check failed (exit ${code})`);
            moved = true;
          }
        }
      }
      if (this.checkHold(name, st, nowMs)) moved = true;
    }
    if (moved) this.touch();
    this.pump();
  }

  /** Ends a hold that ran out and drops holders whose session is gone; true when something changed. */
  private checkHold(copy: string, st: CopyState, nowMs: number): boolean {
    const { hold } = st;
    if (!hold) return false;
    const kind = hold.turn ? "turn" : "hold";
    if (Date.parse(hold.until) <= nowMs) {
      // Not under a holder's own restart: the start isn't counted (giveTurn).
      if (st.queue.some((o) => o.state === "running" && o.requesters.some((r) => has(hold.holders, r.label)))) return false;
      const next = this.nextBlocked(st);
      st.hold = undefined;
      if (next) {
        const text = `[env] ${copy}: your ${kind} ended; next: ${labels(next)}, ${next.action}${target(next) ? ` ${target(next)}` : ""} from ${next.from}`;
        for (const h of hold.holders) this.tell(copy, h, text);
      }
      if (!hold.turn) this.deps.notify("env", `hold on ${copy} by ${names(hold.holders)} expired`);
      return true;
    }
    let changed = false;
    for (const h of [...hold.holders]) {
      if (this.deps.live(h.role, h.instance)) {
        if (!h.goneSince) continue;
        h.goneSince = undefined;
      } else if (!h.goneSince) {
        h.goneSince = new Date(nowMs).toISOString();
      } else if (nowMs - Date.parse(h.goneSince) > GONE_MS) {
        hold.holders = hold.holders.filter((x) => x !== h);
        if (!hold.turn) this.deps.notify("env", `hold on ${copy} by ${h.label} released: its session is gone`);
      } else continue;
      changed = true;
    }
    if (hold.holders.length === 0) st.hold = undefined;
    return changed;
  }

  // ---- views ----

  list(actor?: EnvActor): EnvView[] {
    return this.copies().map((cd) => {
      const st = this.state(cd.name);
      const src = st.source;
      const env = cd.env;
      const recent = this.recent.get(cd.name) ?? [];
      return {
        copy: cd.name,
        env: env.id,
        slot: cd.slot,
        owner: cd.owner?.label,
        description: env.description,
        url: env.url ? expand(env.url, this.vars(cd, src?.checkout ?? this.deps.root)) : undefined,
        source: src,
        hold: st.hold,
        services: env.serviceOrder.map((name) => {
          const s = this.svc(cd.name, name);
          return { name, phase: s.phase, pid: s.pid, since: s.since, detail: s.detail, dependsOn: env.services.get(name)!.dependsOn };
        }),
        tasks: [...env.tasks.values()].map((t) => {
          const last = [...recent].reverse().find((o) => o.action === "run" && o.task === t.name && o.endedAt);
          return {
            name: t.name,
            description: t.description,
            last: last ? { at: last.endedAt!, ok: last.state === "done" } : undefined,
          };
        }),
        queue: st.queue.map((o) => ({
          id: o.id,
          action: o.action,
          target: target(o),
          from: o.from,
          by: o.requesters.map((r) => r.label),
          state: o.state,
          progress: o.progress,
        })),
        recent: recent.map((o) => ({
          at: o.endedAt ?? o.queuedAt,
          action: o.action,
          target: target(o),
          by: o.requesters.map((r) => r.label),
          state: o.state,
          result: o.result ?? "",
        })),
        may: actor && actor.role !== OWNER ? ALL_ACTIONS.filter((a) => this.may(actor, cd, a)) : undefined,
      };
    });
  }

  logs(copy: string, q: { service?: string; task?: string; lines?: number }): { file: string; text: string } {
    const cd = this.resolveCopy(copy);
    let file: string;
    if (q.task !== undefined) {
      if (!cd.env.tasks.has(q.task)) throw new HttpError(404, `team: ${cd.name} has no task ${q.task}`);
      file = this.taskLog(cd.name, q.task);
    } else {
      const service = q.service ?? (cd.env.services.size === 1 ? cd.env.serviceOrder[0] : undefined);
      if (!service) throw new HttpError(400, `team: name a service or task (services: ${cd.env.serviceOrder.join(", ")})`);
      if (!cd.env.services.has(service)) throw new HttpError(404, `team: ${cd.name} has no service ${service}`);
      file = this.serviceLog(cd.name, service);
    }
    if (!existsSync(file)) throw new HttpError(404, `team: no log yet for ${cd.name} (${file})`);
    return { file, text: tail(file, q.lines ?? 80) };
  }
}
