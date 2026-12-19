// Retires what per-project hubs (before the machine hub) left behind: their systemd user units
// (`omp-team-<hash>.service`) and pid-file hubs still running for a project the machine hub now serves.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { configPath, serviceFile, stateDir } from "../shared/paths.ts";
import { isoNow } from "../shared/time.ts";

const LEGACY_UNIT = /^omp-team-[0-9a-f]{12}\.service$/;

/** The team root a legacy unit ran its hub for: its `WorkingDirectory=` (systemd `%%` unescaped). */
export function legacyUnitRoot(text: string): string | undefined {
  return /^WorkingDirectory=(.+)$/m.exec(text)?.[1]?.trim().replaceAll("%%", "%");
}

/** Disables and removes every legacy unit; returns the roots they served (the machine hub opens those projects). */
export function retireLegacyUnits(): string[] {
  const dir = dirname(serviceFile());
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => LEGACY_UNIT.test(n));
  } catch {
    return [];
  }
  const systemctl = Bun.which("systemctl");
  const roots: string[] = [];
  for (const name of names) {
    const file = join(dir, name);
    const root = legacyUnitRoot(readFileSync(file, "utf8"));
    if (root) roots.push(root);
    if (systemctl) {
      const r = spawnSync(systemctl, ["--user", "disable", "--now", name], { encoding: "utf8" });
      if (r.status !== 0) console.error(isoNow(), `legacy unit ${name}: systemctl disable --now failed: ${`${r.stdout ?? ""}${r.stderr ?? ""}`.trim()}`);
    }
    rmSync(file, { force: true });
    console.log(isoNow(), `retired legacy hub unit ${name}${root ? ` (${root})` : ""}`);
  }
  if (names.length && systemctl) spawnSync(systemctl, ["--user", "daemon-reload"]);
  return roots;
}

/** `stateDir` from team.jsonc without a JSONC parser: the first `"stateDir": "<value>"`. */
export function configuredStateDir(root: string): string | undefined {
  try {
    return /"stateDir"\s*:\s*"([^"]+)"/.exec(readFileSync(configPath(root), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** True only for a process whose command line runs a hub (`hub/main.ts`): a stale pid may belong to anything now. */
function isHub(pid: number): boolean {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("hub/main.ts");
  } catch {
    return false;
  }
}

/** Stops a per-project hub still running for `root` and removes its pid and board files. */
export async function retireLegacyHub(root: string): Promise<void> {
  const state = stateDir(root, configuredStateDir(root));
  const pidFile = join(state, "hub.pid");
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : 0;
  if (pid && pid !== process.pid && alive(pid) && isHub(pid)) {
    process.kill(pid, "SIGTERM");
    const deadline = Date.now() + 5_000;
    while (alive(pid) && Date.now() < deadline) await Bun.sleep(100);
    console.log(isoNow(), alive(pid) ? `legacy hub pid ${pid} for ${root} did not stop` : `stopped legacy hub pid ${pid} for ${root}`);
  }
  for (const file of [pidFile, join(state, "board.url")]) rmSync(file, { force: true });
}
