// The machine hub as a systemd user service (`omp-team service install`), so schedules fire with no role session
// open, plus the pid-file stop the CLI uses for a hub it started itself.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { HubClient, isConnectionError } from "../client/hub-client.ts";
import { homeFiles, SERVICE_NAME, serviceFile, teamHome } from "../shared/paths.ts";
import type { DaemonHealth } from "../shared/protocol.ts";

const HUB_MAIN = fileURLToPath(new URL("../hub/main.ts", import.meta.url));
const READY_MS = 5_000;

export function readPid(): number | undefined {
  try {
    return Number(readFileSync(homeFiles().pid, "utf8").trim()) || undefined;
  } catch {
    return undefined;
  }
}

/** Stops the hub by its pid file; false when none ran. */
export async function stopHub(): Promise<boolean> {
  const pid = readPid();
  if (!pid) return false;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return false;
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await Bun.sleep(100);
  }
  throw new Error(`hub pid ${pid} did not stop within 5 s`);
}

// systemd expands `%` specifiers everywhere; ExecStart/Environment take C-style quoted words, WorkingDirectory a bare path.
const literal = (s: string) => s.replaceAll("%", "%%");
const quote = (s: string) => `"${literal(s).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** `env`: PATH plus the hub settings set at install (`OMP_TEAM_HOME`, `OMP_TEAM_BOARD_PORT`). */
export function unitText(bun: string, hubMain: string, home: string, env: Record<string, string>): string {
  return `[Unit]
Description=omp-team hub (serves every project)

[Service]
Type=simple
WorkingDirectory=${literal(home)}
ExecStart=${quote(bun)} ${quote(hubMain)}
${Object.entries(env)
  .map(([k, v]) => `Environment=${quote(`${k}=${v}`)}\n`)
  .join("")}Restart=always
RestartSec=2
KillMode=process

[Install]
WantedBy=default.target
`;
}

function systemctl(...args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

function must(...args: string[]): void {
  const r = systemctl(...args);
  if (!r.ok) throw new Error(`team: systemctl --user ${args.join(" ")} failed: ${r.out}`);
}

/** Waits for the hub to answer on its socket. */
export async function waitHealthy(): Promise<DaemonHealth> {
  const client = new HubClient();
  const deadline = Date.now() + READY_MS;
  for (;;) {
    try {
      return await client.get<DaemonHealth>("/hub/health");
    } catch (error) {
      if (!isConnectionError(error) || Date.now() > deadline) throw error;
    }
    await Bun.sleep(150);
  }
}

export async function installService(): Promise<DaemonHealth> {
  if (!Bun.which("systemctl")) throw new Error("team: omp-team service needs systemd (systemctl --user)");
  const file = serviceFile();
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(teamHome(), { recursive: true });
  const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  for (const k of ["OMP_TEAM_HOME", "OMP_TEAM_BOARD_PORT"]) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  writeFileSync(file, unitText(process.execPath, HUB_MAIN, teamHome(), env));
  must("daemon-reload");
  must("enable", SERVICE_NAME);
  // The unit exists before the old hub stops, so sessions that notice the gap start the unit, not a stray hub.
  await stopHub();
  must("restart", SERVICE_NAME);
  return waitHealthy();
}

export function uninstallService(): boolean {
  const file = serviceFile();
  if (!existsSync(file)) return false;
  systemctl("disable", "--now", SERVICE_NAME);
  rmSync(file);
  must("daemon-reload");
  return true;
}

export function serviceState(): { installed: boolean; enabled: string; active: string } {
  if (!existsSync(serviceFile())) return { installed: false, enabled: "-", active: "-" };
  return { installed: true, enabled: systemctl("is-enabled", SERVICE_NAME).out, active: systemctl("is-active", SERVICE_NAME).out };
}

/** `systemctl --user <verb>` on the hub's unit (hub start/stop/restart when the service is installed). */
export function serviceVerb(verb: "start" | "stop" | "restart"): void {
  must(verb, SERVICE_NAME);
}

export function lingerOff(): boolean {
  const r = spawnSync("loginctl", ["show-user", process.env.USER ?? "", "-p", "Linger"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() === "Linger=no";
}
