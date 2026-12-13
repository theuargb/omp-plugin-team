// Process-group helpers for environment services and tasks (Node APIs).
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { constants } from "node:os";

export interface SpawnOpts {
  cwd: string;
  env: Record<string, string | undefined>;
  /** Log file; stdout and stderr are appended to it. */
  log: string;
}

export interface Spawned {
  /** Process group id (the leader's pid). */
  pid: number;
  /** Exit code; a signal maps to 128+n. Never rejects. */
  exited: Promise<number>;
}

/** Runs `bash -c cmd` as the leader of a new process group, detached from the hub's lifetime. */
export function spawnGroup(cmd: string, opts: SpawnOpts): Spawned {
  const fd = openSync(opts.log, "a");
  try {
    const child = spawn("bash", ["-c", cmd], { cwd: opts.cwd, env: opts.env as NodeJS.ProcessEnv, detached: true, stdio: ["ignore", fd, fd] });
    const { promise: exited, resolve } = Promise.withResolvers<number>();
    child.on("error", () => resolve(127));
    child.on("exit", (code, signal) => resolve(code ?? 128 + (signal ? (constants.signals[signal] ?? 0) : 0)));
    child.unref();
    return { pid: child.pid ?? 0, exited };
  } finally {
    closeSync(fd);
  }
}

export function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
}

export interface RunOpts extends SpawnOpts {
  timeoutMs: number;
}

/** Runs a command to completion; on timeout the group gets SIGTERM, SIGKILL 10 s later, and the code is 124. */
export async function runCommand(cmd: string, opts: RunOpts): Promise<{ code: number }> {
  const { pid, exited } = spawnGroup(cmd, opts);
  let timedOut = false;
  let killTimer: NodeJS.Timeout | undefined;
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup(pid, "SIGTERM");
    killTimer = setTimeout(() => killGroup(pid, "SIGKILL"), 10_000);
  }, opts.timeoutMs);
  try {
    const code = await exited;
    return { code: timedOut ? 124 : code };
  } finally {
    clearTimeout(timer);
    clearTimeout(killTimer);
    if (timedOut) killGroup(pid, "SIGKILL");
  }
}

/** Last `lines` lines of a file; "" when it does not exist. */
export function tail(file: string, lines: number): string {
  if (!existsSync(file)) return "";
  const text = readFileSync(file, "utf8").replace(/\n+$/, "");
  return text.split("\n").slice(-lines).join("\n");
}
