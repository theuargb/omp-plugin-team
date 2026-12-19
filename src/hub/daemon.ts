// The machine hub: one process per user serving every project (team root) it has seen, one `Hub` each. A project
// registers itself the first time a client names it on the socket and stays in the registry (projects.json) until
// `omp-team projects forget`, so its schedules and environments run with no session open.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute } from "node:path";
import type { DaemonHealth, ProjectView } from "../shared/protocol.ts";
import { isoNow } from "../shared/time.ts";
import { HttpError } from "./errors.ts";
import { Hub } from "./hub.ts";
import { retireLegacyHub } from "./legacy.ts";
import { UsageCache } from "./omp.ts";

/** Board palette size (src/board/client/project.ts PROJECT_COLORS). */
const COLORS = 8;
const ALL = "all";

export interface Project {
  id: string;
  name: string;
  root: string;
  /** The project's team.jsonc. */
  config: string;
  color: number;
  hub: Hub;
  unsubscribe: () => void;
}

interface RegistryEntry {
  id: string;
  root: string;
  config: string;
  color: number;
}

export interface DaemonOptions {
  version: string;
  /** projects.json; absent: in memory only (tests). */
  registry?: string;
}

const ACTIVE_PHASES: Record<string, true> = { starting: true, running: true, stopping: true };

export class Daemon {
  readonly version: string;
  readonly usage = new UsageCache(homedir());
  socket = "";
  boardBase?: string;
  private readonly projects = new Map<string, Project>();
  private readonly opening = new Map<string, Promise<Project>>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: DaemonOptions) {
    this.version = options.version;
  }

  /** Opens every registered project; a broken registry is set aside, a broken project only logged. */
  async load(): Promise<void> {
    const file = this.options.registry;
    if (!file || !existsSync(file)) return;
    let entries: RegistryEntry[];
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { projects?: unknown };
      if (!Array.isArray(parsed.projects)) throw new Error("no projects array");
      entries = parsed.projects as RegistryEntry[];
    } catch (error) {
      const aside = `${file}.bad-${Date.now()}`;
      console.error(isoNow(), `project registry ${file} unreadable (${(error as Error).message}); moved to ${aside}`);
      renameSync(file, aside);
      return;
    }
    for (const e of entries) {
      try {
        await this.open(e.root, e.config, e);
      } catch (error) {
        console.error(isoNow(), `project ${e.id} (${e.root}): ${(error as Error).message}`);
      }
    }
  }

  /** The project at `root`, opened (and registered) on first use. */
  open(root: string, config: string, saved?: RegistryEntry): Promise<Project> {
    if (!isAbsolute(root)) return Promise.reject(new HttpError(400, "team: project root must be absolute"));
    const known = this.byRoot(root);
    if (known) {
      if (known.config !== config) {
        return Promise.reject(new HttpError(409, `team: the hub serves ${root} with ${known.config}; run omp-team projects forget ${known.id} first`));
      }
      return Promise.resolve(known);
    }
    if (!existsSync(config)) return Promise.reject(new HttpError(404, `team: no team config at ${config} (run: omp-team init)`));
    let pending = this.opening.get(root);
    if (!pending) {
      pending = this.create(root, config, saved).finally(() => this.opening.delete(root));
      this.opening.set(root, pending);
    }
    return pending;
  }

  private async create(root: string, config: string, saved?: RegistryEntry): Promise<Project> {
    await retireLegacyHub(root);
    const hub = new Hub(root, { version: this.version, configFile: config });
    const project = this.register(hub, saved?.id ?? this.freeId(root), saved?.color ?? this.freeColor());
    if (hub.configError) console.error(isoNow(), `${project.id}: config: ${hub.configError}`);
    console.log(isoNow(), `serving ${project.id} (${root})`);
    return project;
  }

  /** Serves an existing Hub (tests); replaces a project at the same root, keeping its id and colour. */
  add(hub: Hub): Project {
    const prev = this.byRoot(hub.root);
    if (prev) {
      prev.unsubscribe();
      this.projects.delete(prev.id);
    }
    return this.register(hub, prev?.id ?? this.freeId(hub.root), prev?.color ?? this.freeColor());
  }

  private register(hub: Hub, id: string, color: number): Project {
    hub.socket = this.socket;
    hub.boardUrl = this.boardUrlOf(id);
    const project: Project = { id, name: basename(hub.root), root: hub.root, config: hub.configFile, color, hub, unsubscribe: hub.onChange(() => this.changed()) };
    this.projects.set(id, project);
    this.persist();
    this.changed();
    return project;
  }

  private freeId(root: string): string {
    const base = basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";
    let id = base;
    for (let n = 2; id === ALL || this.projects.has(id); n++) id = `${base}-${n}`;
    return id;
  }

  private freeColor(): number {
    const used = new Set([...this.projects.values()].map((p) => p.color));
    for (let c = 0; c < COLORS; c++) if (!used.has(c)) return c;
    return this.projects.size % COLORS;
  }

  private boardUrlOf(id: string): string | undefined {
    return this.boardBase && `${this.boardBase}cards?project=${encodeURIComponent(id)}`;
  }

  private persist(): void {
    const file = this.options.registry;
    if (!file) return;
    const projects: RegistryEntry[] = [...this.projects.values()].map(({ id, root, config, color }) => ({ id, root, config, color }));
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ projects }, null, 2)}\n`);
    renameSync(`${file}.tmp`, file);
  }

  byRoot(root: string): Project | undefined {
    for (const p of this.projects.values()) if (p.root === root) return p;
    return undefined;
  }

  get(id: string): Project | undefined {
    return this.projects.get(id);
  }

  list(): ProjectView[] {
    return [...this.projects.values()]
      .map((p) => ({
        id: p.id,
        name: p.name,
        root: p.root,
        color: p.color,
        ...p.hub.summary(),
        configError: p.hub.configError,
        trackerError: p.hub.trackerError,
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  /** Where the hub listens; every project's health reports it. */
  setEndpoints(socket: string, boardBase: string | undefined): void {
    this.socket = socket;
    this.boardBase = boardBase;
    for (const p of this.projects.values()) {
      p.hub.socket = socket;
      p.hub.boardUrl = this.boardUrlOf(p.id);
    }
  }

  /** Stops serving a project (id or root); refused while it has live sessions or running environment services. */
  forget(idOrRoot: string): void {
    const p = this.projects.get(idOrRoot) ?? this.byRoot(idOrRoot);
    if (!p) throw new HttpError(404, `team: no project ${idOrRoot}`);
    const { sessions } = p.hub.summary();
    if (sessions > 0) throw new HttpError(409, `team: ${p.name} has ${sessions} live session${sessions === 1 ? "" : "s"}; stop them first`);
    if (p.hub.envs.list().some((e) => e.services.some((s) => ACTIVE_PHASES[s.phase]))) {
      throw new HttpError(409, `team: ${p.name} has running environment services; stop them first`);
    }
    p.unsubscribe();
    this.projects.delete(p.id);
    this.persist();
    this.changed();
    console.log(isoNow(), `forgot ${p.id} (${p.root})`);
  }

  async tick(): Promise<void> {
    await Promise.all(
      [...this.projects.values()].map((p) => p.hub.tick().catch((error: unknown) => console.error(isoNow(), `${p.id}: tick failed:`, error))),
    );
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  changed(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // a closed stream; its abort handler unsubscribes
      }
    }
  }

  health(): DaemonHealth {
    return { version: this.version, pid: process.pid, socket: this.socket, board: this.boardBase, projects: this.list() };
  }
}
