// The hub as a systemd user service (`omp-team service install`), so schedules fire with no role session open, plus
// the pid-file stop the CLI uses for a hub it started itself.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { HubClient, isConnectionError } from "../client/hub-client.ts";
import { loadConfig } from "../config/load.ts";
import { hubFiles, serviceFile, serviceName, stateDir } from "../shared/paths.ts";
import type { Health } from "../shared/protocol.ts";

const HUB_MAIN = fileURLToPath(new URL("../hub/main.ts", import.meta.url));
const READY_MS = 5_000;

export function readPid(root: string): number | undefined {
  try {
    const config = loadConfig(root);
    const pid = Number(readFileSync(hubFiles(stateDir(root, config.stateDir)).pid, "utf8").trim());
    return pid || undefined;
  } catch {
    return undefined;
  }
}

/** Stops the hub by its pid file; false when none ran. */
export async function stopHub(root: string): Promise<boolean> {
  const pid = readPid(root);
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

export function unitText(root: string, bun: string, hubMain: string, path: string): string {
  return `[Unit]
Description=omp-team hub for ${literal(root)}

[Service]
Type=simple
WorkingDirectory=${literal(root)}
ExecStart=${quote(bun)} ${quote(hubMain)} --root ${quote(root)}
Environment=${quote(`PATH=${path}`)}
Restart=always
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
export async function waitHealthy(root: string): Promise<Health> {
  const client = new HubClient(root);
  const deadline = Date.now() + READY_MS;
  for (;;) {
    try {
      return await client.get<Health>("/health");
    } catch (error) {
      if (!isConnectionError(error) || Date.now() > deadline) throw error;
    }
    await Bun.sleep(150);
  }
}

export async function installService(root: string): Promise<Health> {
  if (!Bun.which("systemctl")) throw new Error("team: omp-team service needs systemd (systemctl --user)");
  const file = serviceFile(root);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, unitText(root, process.execPath, HUB_MAIN, process.env.PATH ?? "/usr/bin:/bin"));
  must("daemon-reload");
  must("enable", serviceName(root));
  // The unit exists before the old hub stops, so sessions that notice the gap start the unit, not a stray hub.
  await stopHub(root);
  must("restart", serviceName(root));
  return waitHealthy(root);
}

export function uninstallService(root: string): boolean {
  const file = serviceFile(root);
  if (!existsSync(file)) return false;
  systemctl("disable", "--now", serviceName(root));
  rmSync(file);
  must("daemon-reload");
  return true;
}

export function serviceState(root: string): { installed: boolean; enabled: string; active: string } {
  if (!existsSync(serviceFile(root))) return { installed: false, enabled: "-", active: "-" };
  return { installed: true, enabled: systemctl("is-enabled", serviceName(root)).out, active: systemctl("is-active", serviceName(root)).out };
}

/** `systemctl --user <verb>` on the root's unit (hub start/stop/restart when the service is installed). */
export function serviceVerb(root: string, verb: "start" | "stop" | "restart"): void {
  must(verb, serviceName(root));
}

export function lingerOff(): boolean {
  const r = spawnSync("loginctl", ["show-user", process.env.USER ?? "", "-p", "Linger"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() === "Linger=no";
}
