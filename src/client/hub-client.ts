// Talks to a team root's hub over its unix socket; starts the hub when it is not running. Dependency-free (runs inside
// omp): the hub's code is never imported here, only spawned.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { configPath, hubFiles, serviceFile, serviceName, socketPath, stateDir } from "../shared/paths.ts";
import type { Health } from "../shared/protocol.ts";

export class HubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** True for "nobody listens on the socket" (hub not running or socket stale). */
export function isConnectionError(error: unknown): boolean {
  return !(error instanceof HubError);
}

const HUB_MAIN = fileURLToPath(new URL("../hub/main.ts", import.meta.url));
const START_TIMEOUT_MS = 5_000;

export class HubClient {
  static readonly RETRY_MS = 2_000;
  readonly socket: string;

  constructor(readonly root: string) {
    this.socket = socketPath(root);
  }

  async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const res = await fetch(`http://hub${path}`, {
      method,
      unix: this.socket,
      signal,
      // Env actions may wait up to 600 s for their result; long polls end on their own.
      timeout: false,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = res.headers.get("content-type") ?? "";
    const payload: unknown = type.includes("json") ? await res.json() : await res.text();
    if (!res.ok) {
      const message = typeof payload === "object" && payload !== null && "error" in payload ? String(payload.error) : String(payload);
      throw new HubError(res.status, message);
    }
    return payload as T;
  }

  get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return this.request<T>("GET", path, undefined, signal);
  }

  post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return this.request<T>("POST", path, body, signal);
  }

  /** The hub's health, starting the hub first when nobody answers. */
  async ensureHub(): Promise<Health> {
    try {
      return await this.get<Health>("/health");
    } catch (error) {
      if (!isConnectionError(error)) throw error;
    }
    const state = stateDir(this.root, configuredStateDir(this.root));
    let log = hubFiles(state).log;
    if (existsSync(serviceFile(this.root))) {
      // Installed as a user service (omp-team service install): systemd owns the hub's lifetime.
      const r = spawnSync("systemctl", ["--user", "start", serviceName(this.root)], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`team: systemctl --user start ${serviceName(this.root)} failed: ${(r.stderr ?? "").trim()}`);
      log = `journalctl --user -u ${serviceName(this.root)}`;
    } else {
      const bun = Bun.which("bun");
      if (!bun) throw new Error("team: omp-team needs bun in PATH to run its hub");
      mkdirSync(state, { recursive: true });
      const fd = openSync(log, "a");
      const child = spawn(bun, [HUB_MAIN, "--root", this.root], { detached: true, stdio: ["ignore", fd, fd], cwd: this.root });
      child.unref();
    }
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await Bun.sleep(200);
      try {
        return await this.get<Health>("/health");
      } catch (error) {
        if (!isConnectionError(error)) throw error;
      }
    }
    throw new Error(`team: hub did not start, see ${log}`);
  }
}

/** `stateDir` from team.jsonc without a JSONC parser: the first `"stateDir": "<value>"`. */
function configuredStateDir(root: string): string | undefined {
  try {
    const text = readFileSync(configPath(root), "utf8");
    return /"stateDir"\s*:\s*"([^"]+)"/.exec(text)?.[1];
  } catch {
    return undefined;
  }
}
