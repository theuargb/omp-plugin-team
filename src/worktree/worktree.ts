// Per-role git worktrees: each instance of a role with `worktree: true` works in its own persistent checkout
// (`<worktrees.dir>/<slot>`, branch `team/<slot>`), prepared by the configured setup command whenever its inputs change.
// Node APIs only (CLI + hub).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { CompiledConfig } from "../config/schema.ts";
import { acquire, type LockSpec, specsFor } from "../locks/locks.ts";
import { hubFiles, stateDir } from "../shared/paths.ts";

export interface WorktreeSlot {
  /** `implementer-2`, `review`. */
  name: string;
  /** `implementer#2`, `review`: the role label. */
  label: string;
  role: string;
  instance: number;
  path: string;
  branch: string;
}

export interface WorktreeInfo extends WorktreeSlot {
  exists: boolean;
  prepared: boolean;
  head?: string;
  dirty?: boolean;
}

/** Where the worktree of `role`'s `instance` lives; undefined when the role has none. */
export function worktreeSlot(config: CompiledConfig, root: string, role: string, instance: number): WorktreeSlot | undefined {
  const def = config.roles.get(role);
  if (!def?.worktree) return undefined;
  const multi = def.maxInstances > 1;
  const name = multi ? `${role}-${instance}` : role;
  const dir = resolve(root, config.worktrees.dir ?? `../${basename(resolve(root))}-worktrees`);
  return { name, label: multi ? `${role}#${instance}` : role, role, instance, path: join(dir, name), branch: `team/${name}` };
}

/** Parses `role` / `role#N` into a worktree slot; throws when the role has no worktree. */
export function slotOf(config: CompiledConfig, root: string, text: string): WorktreeSlot {
  const [role = "", n] = text.split("#");
  const instance = n === undefined ? 1 : Number(n);
  const def = config.roles.get(role);
  if (!def) throw new Error(`team: unknown role ${role} (roles: ${[...config.roles.keys()].join(", ")})`);
  if (!Number.isInteger(instance) || instance < 1 || instance > def.maxInstances) throw new Error(`team: ${role} has instances 1–${def.maxInstances}`);
  const slot = worktreeSlot(config, root, role, instance);
  if (!slot) throw new Error(`team: role ${role} has no worktree (roles.${role}.worktree)`);
  return slot;
}

function git(cwd: string, args: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() || String(r.error ?? "") };
}

function listed(root: string): Set<string> {
  const r = git(root, ["worktree", "list", "--porcelain"]);
  if (!r.ok) throw new Error(`team: worktrees need git (${root}): ${r.err}`);
  return new Set(r.out.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => resolve(l.slice(9))));
}

/** Creates the slot's worktree (and branch) when missing. */
export function ensureWorktree(config: CompiledConfig, root: string, slot: WorktreeSlot): void {
  if (listed(root).has(slot.path)) return;
  if (existsSync(slot.path)) throw new Error(`team: ${slot.path} exists but is not a worktree of ${root}; move it away`);
  mkdirSync(resolve(slot.path, ".."), { recursive: true });
  const has = git(root, ["show-ref", "--verify", "-q", `refs/heads/${slot.branch}`]).ok;
  const base = config.worktrees.base ?? (git(root, ["symbolic-ref", "--short", "-q", "HEAD"]).out || "HEAD");
  const r = git(root, has ? ["worktree", "add", slot.path, slot.branch] : ["worktree", "add", "-b", slot.branch, slot.path, base]);
  if (!r.ok) throw new Error(`team: git worktree add ${slot.path} failed: ${r.err}`);
}

function stampFile(config: CompiledConfig, root: string, slot: WorktreeSlot): string {
  return join(hubFiles(stateDir(root, config.stateDir)).worktrees, `${slot.name}.stamp`);
}

/** sha256 of the setup command and the contents of its `setupWhen` files in the worktree. */
function stampOf(config: CompiledConfig, slot: WorktreeSlot): string {
  const hash = createHash("sha256").update(config.worktrees.setup ?? "").update("\0");
  for (const file of config.worktrees.setupWhen) {
    const path = join(slot.path, file);
    hash.update(`${file}\0`).update(existsSync(path) ? readFileSync(path) : "").update("\0");
  }
  return hash.digest("hex");
}

function stampCurrent(config: CompiledConfig, root: string, slot: WorktreeSlot): boolean {
  const file = stampFile(config, root, slot);
  return existsSync(file) && readFileSync(file, "utf8") === stampOf(config, slot);
}

/**
 * Creates the worktree when missing and runs `worktrees.setup` in it when its inputs changed since the last successful
 * run. The first setup runs under the slot's own lock plus `setupLock`, re-runs under the slot's lock only: a session
 * start must not queue behind other sessions' heavy commands. `ran` tells whether the setup ran.
 */
export async function prepareWorktree(
  config: CompiledConfig,
  root: string,
  slot: WorktreeSlot,
  opts: { onOutput?: (text: string) => void; onWait?: (resource: string) => void; onSetup?: () => void; waitMs?: number } = {},
): Promise<{ path: string; ran: boolean }> {
  ensureWorktree(config, root, slot);
  const setup = config.worktrees.setup;
  if (!setup || stampCurrent(config, root, slot)) return { path: slot.path, ran: false };
  const state = stateDir(root, config.stateDir);
  const specs: LockSpec[] = [{ resource: `worktree-${slot.name}`, dir: join(state, "locks"), capacity: 1 }];
  // A stamp means setup succeeded here before.
  if (config.worktrees.setupLock && !existsSync(stampFile(config, root, slot))) specs.push(...specsFor(config, root, [config.worktrees.setupLock]));
  const release = await acquire(specs, { label: `worktree ${slot.name}`, command: setup, root }, {
    waitMs: opts.waitMs ?? 2 * 3_600_000,
    onWait: (text, resource) => {
      opts.onOutput?.(`${text}\n`);
      opts.onWait?.(resource);
    },
    held: new Set((process.env.OMP_TEAM_LOCKS ?? "").split(",").filter(Boolean)),
  });
  try {
    if (stampCurrent(config, root, slot)) return { path: slot.path, ran: false };
    const files = hubFiles(state);
    mkdirSync(files.worktrees, { recursive: true });
    const log = join(files.worktrees, `${slot.name}.setup.log`);
    const fd = openSync(log, "w");
    opts.onSetup?.();
    const child = spawn("bash", ["-c", setup], {
      cwd: slot.path,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, OMP_TEAM_MAIN: root, OMP_TEAM_WORKTREE: slot.path, OMP_TEAM_WORKTREE_NAME: slot.name },
    });
    const forward = (chunk: Buffer) => {
      writeFileSync(fd, chunk);
      opts.onOutput?.(chunk.toString());
    };
    child.stdout.on("data", forward);
    child.stderr.on("data", forward);
    const code = await new Promise<number>((done) => {
      child.on("close", (c, signal) => done(c ?? (signal ? 128 : 1)));
      child.on("error", () => done(127));
    });
    closeSync(fd);
    if (code !== 0) {
      const lines = readFileSync(log, "utf8").trimEnd().split("\n").slice(-40).join("\n");
      throw new Error(`team: worktree setup of ${slot.name} failed (exit ${code}); last lines:\n${lines}`);
    }
    writeFileSync(stampFile(config, root, slot), stampOf(config, slot));
    return { path: slot.path, ran: true };
  } finally {
    release();
  }
}

/** Every worktree slot of the config with its state. */
export function listWorktrees(config: CompiledConfig, root: string): WorktreeInfo[] {
  const out: WorktreeInfo[] = [];
  let known: Set<string> | undefined;
  for (const def of config.roles.values()) {
    if (!def.worktree) continue;
    for (let n = 1; n <= def.maxInstances; n++) {
      const slot = worktreeSlot(config, root, def.name, n)!;
      known ??= (() => {
        try {
          return listed(root);
        } catch {
          return new Set<string>();
        }
      })();
      const exists = known.has(slot.path) && existsSync(slot.path);
      const info: WorktreeInfo = { ...slot, exists, prepared: exists && (!config.worktrees.setup || stampCurrent(config, root, slot)) };
      if (exists) {
        info.head = git(slot.path, ["rev-parse", "--short", "HEAD"]).out || undefined;
        info.dirty = git(slot.path, ["status", "--porcelain"]).out !== "";
      }
      out.push(info);
    }
  }
  return out;
}

/** Removes the slot's worktree (its branch stays). */
export function removeWorktree(config: CompiledConfig, root: string, slot: WorktreeSlot, force: boolean): void {
  const r = git(root, ["worktree", "remove", ...(force ? ["--force"] : []), slot.path]);
  if (!r.ok) throw new Error(`team: git worktree remove ${slot.path} failed: ${r.err}`);
  rmSync(stampFile(config, root, slot), { force: true });
}
