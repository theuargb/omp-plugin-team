// Where a team lives on disk. Dependency-free: the omp extension imports it.
import { existsSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

export const CONFIG_FILE = join(".agents", "team.jsonc");
export const DEFAULT_STATE_DIR = ".team";

/**
 * The team root: the nearest directory at or above `cwd` holding `.agents/team.jsonc`, or `$OMP_TEAM_CONFIG`'s. A linked
 * git worktree of a team's checkout belongs to that checkout's team (one hub, one tracker).
 */
export function findTeamRoot(cwd: string): string | undefined {
  const override = process.env.OMP_TEAM_CONFIG;
  if (override) return dirname(dirname(resolve(override)));
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, CONFIG_FILE))) return mainCheckoutOf(dir) ?? dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The main checkout of a linked worktree `dir` when that checkout holds a team config; undefined otherwise (no git spawn). */
export function mainCheckoutOf(dir: string): string | undefined {
  let gitFile: string;
  try {
    gitFile = readFileSync(join(dir, ".git"), "utf8");
  } catch {
    return undefined; // no .git, or a directory (a main checkout)
  }
  const m = /^gitdir:\s*(.+)$/m.exec(gitFile);
  if (!m) return undefined;
  const gitDir = resolve(dir, m[1]!.trim());
  let common: string;
  try {
    common = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf8").trim());
  } catch {
    return undefined; // submodules have no commondir
  }
  if (basename(common) !== ".git") return undefined;
  const main = dirname(common);
  return existsSync(join(main, CONFIG_FILE)) ? main : undefined;
}

export function configPath(root: string): string {
  const override = process.env.OMP_TEAM_CONFIG;
  return override ? resolve(override) : join(root, CONFIG_FILE);
}

/** The machine hub's own files (pid, log, board URL, project registry): `$OMP_TEAM_HOME`, else XDG state. */
export function teamHome(): string {
  return process.env.OMP_TEAM_HOME || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "omp-team");
}

export function homeFiles() {
  const home = teamHome();
  return { pid: join(home, "hub.pid"), log: join(home, "hub.log"), board: join(home, "board.url"), projects: join(home, "projects.json") };
}

/** Unix socket of the machine hub (one per user; `$OMP_TEAM_HOME` gives tests their own). */
export function socketPath(): string {
  if (process.env.OMP_TEAM_HOME) return join(process.env.OMP_TEAM_HOME, "hub.sock");
  if (process.env.XDG_RUNTIME_DIR) return join(process.env.XDG_RUNTIME_DIR, "omp-team.sock");
  return join(tmpdir(), `omp-team-${process.getuid?.() ?? 0}.sock`);
}

/** systemd user unit of the machine hub (`omp-team service install`). */
export const SERVICE_NAME = "omp-team.service";

export function serviceFile(): string {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user", SERVICE_NAME);
}

export function stateDir(root: string, configured?: string): string {
  return resolve(root, configured ?? DEFAULT_STATE_DIR);
}

/** A project's hub state inside its state dir. */
export function hubFiles(state: string) {
  return {
    inbox: join(state, "inbox.jsonl"),
    acks: join(state, "acks.jsonl"),
    router: join(state, "router.json"),
    events: join(state, "events.jsonl"),
    roster: join(state, "roster.json"),
    chat: join(state, "chat.jsonl"),
    paused: join(state, "paused.json"),
    schedules: join(state, "schedules.json"),
    env: join(state, "env"),
    worktrees: join(state, "worktrees"),
  };
}
