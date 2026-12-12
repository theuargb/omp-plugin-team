// Where a team lives on disk. Dependency-free: the omp extension imports it.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const CONFIG_FILE = join(".agents", "team.jsonc");
export const DEFAULT_STATE_DIR = ".team";

/** The team root: the nearest directory at or above `cwd` holding `.agents/team.jsonc`, or `$OMP_TEAM_CONFIG`'s. */
export function findTeamRoot(cwd: string): string | undefined {
  const override = process.env.OMP_TEAM_CONFIG;
  if (override) return dirname(dirname(resolve(override)));
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, CONFIG_FILE))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function configPath(root: string): string {
  const override = process.env.OMP_TEAM_CONFIG;
  return override ? resolve(override) : join(root, CONFIG_FILE);
}

/** Unix socket of the root's hub; hashed so the path stays under the 108-byte limit. */
export function socketPath(root: string): string {
  return join(process.env.XDG_RUNTIME_DIR || tmpdir(), `omp-team-${rootHash(root)}.sock`);
}

/** Short stable id of a team root (socket and service names). */
export function rootHash(root: string): string {
  return createHash("sha1").update(resolve(root)).digest("hex").slice(0, 12);
}

/** systemd user unit of the root's hub (`omp-team service install`). */
export function serviceName(root: string): string {
  return `omp-team-${rootHash(root)}.service`;
}

export function serviceFile(root: string): string {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user", serviceName(root));
}

export function stateDir(root: string, configured?: string): string {
  return resolve(root, configured ?? DEFAULT_STATE_DIR);
}

/** The hub's files inside the state dir. */
export function hubFiles(state: string) {
  return {
    pid: join(state, "hub.pid"),
    log: join(state, "hub.log"),
    board: join(state, "board.url"),
    inbox: join(state, "inbox.jsonl"),
    acks: join(state, "acks.jsonl"),
    router: join(state, "router.json"),
    events: join(state, "events.jsonl"),
    roster: join(state, "roster.json"),
    schedules: join(state, "schedules.json"),
    runs: join(state, "runs"),
  };
}
