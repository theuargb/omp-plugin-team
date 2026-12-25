// Named resource locks as directories: a slot is held by whoever created `<resource>.<slot>/` (mkdir is atomic) and
// names itself in holder.json; a slot whose holder process is gone is broken by the next comer. Waiters leave a
// `<resource>.wait.<pid>.<n>.json`, touched on every poll: the oldest live waiters take the free slots first, and the
// board shows the queue. Node APIs only (CLI + hub).
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { CompiledConfig } from "../config/schema.ts";
import { stateDir } from "../shared/paths.ts";
import { isoNow } from "../shared/time.ts";

export interface LockSpec {
  resource: string;
  dir: string;
  capacity: number;
}

export interface Holder {
  label: string;
  pid: number;
  since: string;
  command: string;
  root: string;
}

/** A wait file: `arrived` (ms) orders the queue. */
type Waiter = Holder & { arrived: number };

export interface LockState {
  resource: string;
  scope: "machine" | "root";
  capacity: number;
  description?: string;
  holders: (Holder & { slot: number })[];
  waiting: Holder[];
}

export class LockTimeoutError extends Error {}

const POLL_MS = 250;
const ORPHAN_SLOT_MS = 5_000;
const STALE_BREAK_MS = 10_000;
/** A waiter that hasn't touched its file for this long is gone or stopped; it no longer holds its place. */
const WAITER_STALE_MS = 10_000;

export function lockDir(scope: "machine" | "root", stateDirAbs: string): string {
  return scope === "machine" ? join(process.env.XDG_RUNTIME_DIR || tmpdir(), "omp-team", "locks") : join(stateDirAbs, "locks");
}

export function specsFor(config: CompiledConfig, root: string, names: string[]): LockSpec[] {
  const state = stateDir(root, config.stateDir);
  return names.map((resource) => {
    const def = config.resources.get(resource);
    if (!def) throw new Error(`team: unknown resource ${resource} (resources: ${[...config.resources.keys()].join(", ") || "none"})`);
    return { resource, dir: lockDir(def.scope, state), capacity: def.capacity };
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readHolder(file: string): Holder | undefined {
  try {
    const h = JSON.parse(readFileSync(file, "utf8")) as Holder;
    return typeof h.pid === "number" ? h : undefined;
  } catch {
    return undefined;
  }
}

const slotDir = (spec: LockSpec, slot: number) => join(spec.dir, `${spec.resource}.${slot}`);
let waitSeq = 0;
/** One per acquire: the hub waits for several environments in one process. */
const newWaitFile = (spec: LockSpec) => join(spec.dir, `${spec.resource}.wait.${process.pid}.${++waitSeq}.json`);

function mtime(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

/** A slot whose holder died, or that was left without holder.json for a while (crash between mkdir and write). */
function stale(dir: string): boolean {
  const holder = readHolder(join(dir, "holder.json"));
  if (holder) return !alive(holder.pid);
  const m = mtime(dir);
  return m !== undefined && Date.now() - m > ORPHAN_SLOT_MS;
}

function breakStale(spec: LockSpec, dir: string): void {
  const breaker = join(spec.dir, `${spec.resource}.break`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(breaker);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const m = mtime(breaker);
      if (attempt === 0 && m !== undefined && Date.now() - m > STALE_BREAK_MS) {
        rmSync(breaker, { recursive: true, force: true });
        continue;
      }
      return; // someone else is breaking it
    }
    try {
      if (stale(dir)) rmSync(dir, { recursive: true, force: true });
    } finally {
      rmSync(breaker, { recursive: true, force: true });
    }
    return;
  }
}

/** Takes a free slot of `spec`; undefined when all are held by live holders. */
function trySlot(spec: LockSpec, holder: Holder): string | undefined {
  for (let slot = 1; slot <= spec.capacity; slot++) {
    const dir = slotDir(spec, slot);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        mkdirSync(dir);
        writeFileSync(join(dir, "holder.json"), JSON.stringify(holder) + "\n");
        return dir;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (!stale(dir)) break;
        breakStale(spec, dir);
      }
    }
  }
  return undefined;
}

function holders(spec: LockSpec): (Holder & { slot: number })[] {
  const out: (Holder & { slot: number })[] = [];
  for (let slot = 1; slot <= spec.capacity; slot++) {
    const h = readHolder(join(slotDir(spec, slot), "holder.json"));
    if (h && alive(h.pid)) out.push({ ...h, slot });
  }
  return out;
}

/** Live waiters queued before `mine` (before every newcomer when `mine` is undefined): earlier arrival, then file name. */
function waitersAhead(spec: LockSpec, mine: string | undefined, arrived: number): number {
  const prefix = `${spec.resource}.wait.`;
  let ahead = 0;
  for (const name of readdirSync(spec.dir)) {
    if (!name.startsWith(prefix)) continue;
    const file = join(spec.dir, name);
    if (file === mine) continue;
    const touched = mtime(file);
    if (touched === undefined || Date.now() - touched > WAITER_STALE_MS) continue;
    const waiter = readHolder(file) as Waiter | undefined;
    if (!waiter?.arrived || !alive(waiter.pid)) continue;
    if (mine === undefined || waiter.arrived < arrived || (waiter.arrived === arrived && file < mine)) ahead++;
  }
  return ahead;
}

const clock = (iso: string) => iso.slice(11, 19);
/** A holder's label as `root`'s team sees it: another team's holder (machine-scope locks) carries its project name. */
const labelFor = (h: Holder, root: string) => (h.root === root ? h.label : `${basename(h.root)}: ${h.label}`);
const describe = (h: Holder, root: string) => `${labelFor(h, root)} (pid ${h.pid}, since ${clock(h.since)}): ${h.command}`;

/**
 * Takes every lock in `specs` (resource-name order), waiting up to `waitMs` in total, first come, first served per
 * resource. Resources in `held` are skipped (the caller already holds them). Returns the release function.
 */
export async function acquire(
  specs: LockSpec[],
  holder: Omit<Holder, "pid" | "since">,
  opts: { waitMs: number; onWait: (text: string, resource: string) => void; held: Set<string> },
): Promise<() => void> {
  const taken: string[] = [];
  const waits: string[] = [];
  const release = () => {
    for (const dir of taken) if (readHolder(join(dir, "holder.json"))?.pid === process.pid) rmSync(dir, { recursive: true, force: true });
    for (const file of waits) rmSync(file, { force: true });
    taken.length = 0;
  };
  const deadline = Date.now() + opts.waitMs;
  const me: Holder = { ...holder, pid: process.pid, since: isoNow() };
  try {
    for (const spec of [...specs].sort((a, b) => a.resource.localeCompare(b.resource))) {
      if (opts.held.has(spec.resource)) continue;
      mkdirSync(spec.dir, { recursive: true });
      const arrived = Date.now();
      let waiting: string | undefined;
      for (;;) {
        const free = spec.capacity - holders(spec).length;
        const dir = waitersAhead(spec, waiting, arrived) < free ? trySlot(spec, { ...me, since: isoNow() }) : undefined;
        if (dir) {
          taken.push(dir);
          if (waiting) rmSync(waiting, { force: true });
          break;
        }
        const current = holders(spec);
        if (waiting) {
          const now = new Date();
          utimesSync(waiting, now, now);
        } else {
          waiting = newWaitFile(spec);
          waits.push(waiting);
          writeFileSync(waiting, JSON.stringify({ ...me, arrived } satisfies Waiter) + "\n");
          opts.onWait(`[omp-team lock] waiting for ${spec.resource}, held by: ${current.map((h) => describe(h, me.root)).join("; ") || "unknown"}`, spec.resource);
        }
        if (Date.now() >= deadline) {
          throw new LockTimeoutError(
            `[omp-team lock] gave up after ${Math.round(opts.waitMs / 1000)}s waiting for ${spec.resource}; held by: ${current.map((h) => describe(h, me.root)).join("; ") || "unknown"}`,
          );
        }
        await Bun.sleep(POLL_MS);
      }
    }
  } catch (error) {
    release();
    throw error;
  }
  for (const file of waits) rmSync(file, { force: true });
  return release;
}

/** Current holders and waiters of every configured resource (dead processes omitted); other teams' labels name their project. */
export function readLocks(config: CompiledConfig, root: string): LockState[] {
  const state = stateDir(root, config.stateDir);
  return [...config.resources].map(([resource, def]) => {
    const spec: LockSpec = { resource, dir: lockDir(def.scope, state), capacity: def.capacity };
    const waiting: Holder[] = [];
    let names: string[] = [];
    try {
      names = readdirSync(spec.dir);
    } catch {
      // no lock dir yet
    }
    for (const name of names) {
      if (!name.startsWith(`${resource}.wait.`)) continue;
      const h = readHolder(join(spec.dir, name));
      if (h && alive(h.pid)) waiting.push({ ...h, label: labelFor(h, root) });
    }
    waiting.sort((a, b) => a.since.localeCompare(b.since));
    const held = holders(spec).map((h) => ({ ...h, label: labelFor(h, root) }));
    return { resource, scope: def.scope, capacity: def.capacity, description: def.description, holders: held, waiting };
  });
}

/** Distinct lock dirs of the config (doctor). */
export function lockDirs(config: CompiledConfig, root: string): string[] {
  const state = stateDir(root, config.stateDir);
  return [...new Set([...config.resources.values()].map((d) => resolve(lockDir(d.scope, state))))];
}
