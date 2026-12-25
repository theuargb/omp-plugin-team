// Seed sessions: per role one small saved omp session in which the role's model has read the project's overview files.
// Every new context of the role is a fork of it. Rebuilt when the model, the seed prompt or a listed file changes.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RoleDef } from "../config/schema.ts";
import { isoNow } from "../shared/time.ts";
import { ompPath } from "./omp.ts";

const BUILD_TIMEOUT_MS = 5 * 60_000;

export interface SeedBuild {
  root: string;
  /** Where omp saves the session. */
  dir: string;
  sessionId: string;
  model?: string;
  effort?: string;
  /** Root-relative. */
  files: string[];
  prompt: string;
}

/** Runs one seed session to its end; it must leave `<dir>/…_<sessionId>.jsonl`. */
export type SeedRunner = (build: SeedBuild) => Promise<void>;

interface SeedEntry {
  modelKey: string;
  hash: string;
  path: string;
  at: string;
}

const runOmp: SeedRunner = async ({ root, dir, sessionId, model, effort, files, prompt }) => {
  const omp = ompPath();
  if (!omp) throw new Error("omp not found on the hub's PATH");
  const { OMP_TEAM_ROLE: _role, OMP_TEAM_INSTANCE: _instance, ...env } = process.env;
  const args = ["-p", "--no-tools", "--no-title", "--session-dir", dir, "--session-id", sessionId];
  if (model) args.push("--model", model);
  if (effort) args.push("--thinking", effort);
  const proc = Bun.spawn([omp, ...args, ...files.map((f) => `@${f}`), prompt], {
    cwd: root,
    env,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
    timeout: BUILD_TIMEOUT_MS,
  });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (proc.signalCode) throw new Error(`omp did not finish within ${BUILD_TIMEOUT_MS / 60_000} min`);
  if (code !== 0) throw new Error(stderr.trim().split("\n").at(-1) || `omp exited with ${code}`);
};

export class Seeds {
  private readonly dir: string;
  private readonly index: string;
  private entries: Record<string, SeedEntry> = {};
  /** Role → its build in flight. */
  private readonly building = new Map<string, Promise<string>>();

  constructor(
    private readonly root: string,
    stateDir: string,
    private readonly run: SeedRunner = runOmp,
  ) {
    this.dir = join(stateDir, "seeds");
    this.index = join(stateDir, "seeds.json");
    if (!existsSync(this.index)) return;
    try {
      this.entries = JSON.parse(readFileSync(this.index, "utf8")) as Record<string, SeedEntry>;
    } catch (error) {
      console.error(`seeds: ${this.index} unreadable, rebuilding seeds: ${(error as Error).message}`);
    }
  }

  /** The session file new contexts of the role fork, built when there is none for this model and these files. */
  async get(role: RoleDef, modelKey: string): Promise<string> {
    // A build in flight may be for a model or files that changed since: check again after it.
    await this.building.get(role.name)?.catch(() => {});
    const inFlight = this.building.get(role.name);
    if (inFlight) return inFlight;
    const seed = role.seed!;
    const prompt = readFileSync(resolve(this.root, seed.prompt), "utf8").trim();
    const digest = createHash("sha256").update(prompt);
    for (const file of seed.files) digest.update(`\0${file}\0`).update(readFileSync(resolve(this.root, file)));
    const hash = digest.digest("hex");
    const known = this.entries[role.name];
    if (known && known.modelKey === modelKey && known.hash === hash && existsSync(known.path)) return known.path;
    const build = this.build(role, prompt, { modelKey, hash }).finally(() => this.building.delete(role.name));
    this.building.set(role.name, build);
    return build;
  }

  private async build(role: RoleDef, prompt: string, key: { modelKey: string; hash: string }): Promise<string> {
    mkdirSync(this.dir, { recursive: true });
    const sessionId = randomUUID();
    await this.run({ root: this.root, dir: this.dir, sessionId, model: role.model, effort: role.effort, files: role.seed!.files, prompt });
    const [file] = await Array.fromAsync(new Bun.Glob(`**/*_${sessionId}.jsonl`).scan({ cwd: this.dir, absolute: true }));
    if (!file) throw new Error("omp saved no seed session");
    const old = this.entries[role.name];
    this.entries[role.name] = { ...key, path: file, at: isoNow() };
    writeFileSync(this.index, JSON.stringify(this.entries, null, 1) + "\n");
    if (old) rmSync(old.path, { force: true });
    return file;
  }
}
