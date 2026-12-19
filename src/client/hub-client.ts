// Talks to the machine hub over its unix socket, about one project (team root) when given one; starts the hub when it
// is not running. Dependency-free (runs inside omp): the hub's code is never imported here, only spawned.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { configPath, homeFiles, SERVICE_NAME, serviceFile, socketPath, teamHome } from "../shared/paths.ts";
import { CONFIG_HEADER, type DaemonHealth, type Health, ROOT_HEADER } from "../shared/protocol.ts";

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

  /** `root`: the project requests are about (the hub opens it on first contact); absent: machine routes only. */
  constructor(readonly root?: string) {
    this.socket = socketPath();
  }

  async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.root) {
      headers[ROOT_HEADER] = this.root;
      headers[CONFIG_HEADER] = configPath(this.root);
    }
    const res = await fetch(`http://hub${path}`, {
      method,
      unix: this.socket,
      signal,
      // Env actions may wait up to 600 s for their result; long polls end on their own.
      timeout: false,
      headers,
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

  /** The machine hub's health, starting the hub first when nobody answers. */
  async ensureDaemon(): Promise<DaemonHealth> {
    try {
      return await this.get<DaemonHealth>("/hub/health");
    } catch (error) {
      if (!isConnectionError(error)) throw error;
    }
    let log = homeFiles().log;
    if (existsSync(serviceFile())) {
      // Installed as a user service (omp-team service install): systemd owns the hub's lifetime.
      const r = spawnSync("systemctl", ["--user", "start", SERVICE_NAME], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`team: systemctl --user start ${SERVICE_NAME} failed: ${(r.stderr ?? "").trim()}`);
      log = `journalctl --user -u ${SERVICE_NAME}`;
    } else {
      const bun = Bun.which("bun");
      if (!bun) throw new Error("team: omp-team needs bun in PATH to run its hub");
      mkdirSync(teamHome(), { recursive: true });
      const fd = openSync(log, "a");
      const child = spawn(bun, [HUB_MAIN], { detached: true, stdio: ["ignore", fd, fd], cwd: homedir() });
      child.unref();
    }
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await Bun.sleep(200);
      try {
        return await this.get<DaemonHealth>("/hub/health");
      } catch (error) {
        if (!isConnectionError(error)) throw error;
      }
    }
    throw new Error(`team: hub did not start, see ${log}`);
  }

  /** This project's health (the hub started and the project opened first when needed). */
  async ensureHub(): Promise<Health> {
    if (!this.root) throw new Error("team: ensureHub needs a project root");
    await this.ensureDaemon();
    return this.get<Health>("/health");
  }
}
