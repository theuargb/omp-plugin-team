import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config/load.ts";
import type { CompiledConfig } from "../src/config/schema.ts";
import { HubClient } from "../src/client/hub-client.ts";
import { homeFiles } from "../src/shared/paths.ts";
import type { Health } from "../src/shared/protocol.ts";

export const STARTER = join(import.meta.dir, "fixtures", "starter.jsonc");
export const presetFile = (preset: string) => join(import.meta.dir, "..", "presets", `${preset}.jsonc`);

export function starterConfig(): CompiledConfig {
  return parseConfig(readFileSync(STARTER, "utf8"), "starter.jsonc");
}

export const HUB_MAIN = join(import.meta.dir, "..", "src", "hub", "main.ts");

/**
 * Spawns a machine hub in a fresh `OMP_TEAM_HOME` and opens `root` in it. `board`: the board's base URL; `project`:
 * the root's project id (board API under `${board}api/p/${project}/`).
 */
export async function spawnHub(root: string, env: Record<string, string> = {}) {
  freshHome();
  const proc = Bun.spawn(["bun", HUB_MAIN], { stdout: "ignore", stderr: "inherit", env: { ...process.env, ...env } });
  const urlFile = homeFiles().board;
  // The hub is another process: wait for it to publish its board URL (written once the socket listens).
  for (let i = 0; i < 100 && !existsSync(urlFile); i++) await Bun.sleep(100);
  const client = new HubClient(root);
  const health = await client.get<Health>("/health");
  return { proc, client, board: readFileSync(urlFile, "utf8").trim(), project: new URL(health.board!).searchParams.get("project")! };
}

/** A fresh `OMP_TEAM_HOME` for this test file: its own hub socket, pid file and project registry. */
export function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "omp-team-home-"));
  process.env.OMP_TEAM_HOME = home;
  return home;
}

/** A team root with the starter config and the given cards (`status` = folder); `name`: the root's directory name. */
export function fixtureRoot(cards: Record<string, unknown>[] = [], name?: string): string {
  const tmp = mkdtempSync(join(tmpdir(), "omp-team-test-"));
  const root = name ? join(tmp, name) : tmp;
  mkdirSync(join(root, ".agents"), { recursive: true });
  // No desktop notifications from test hubs.
  const config = readFileSync(STARTER, "utf8").replace('"notify": { "desktop": true }', '"notify": { "desktop": false }');
  writeFileSync(join(root, ".agents", "team.jsonc"), config);
  for (const card of cards) {
    const { status, ...body } = card;
    const dir = join(root, "reports", "cards", String(status));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${String(body.id)}.json`), JSON.stringify(body, null, 2) + "\n");
  }
  return root;
}

export function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

/**
 * A git repo `<base>/main` on branch `trunk` with a committed team config: implementer (2 instances) and review work in
 * worktrees under `<base>/wts`.
 */
export function worktreeRepo(base: string, worktrees: Record<string, unknown> = {}, resources: Record<string, unknown> = {}) {
  const root = join(base, "main");
  mkdirSync(join(root, ".agents"), { recursive: true });
  mkdirSync(join(root, "reports", "cards", "open"), { recursive: true });
  const text = JSON.stringify({
    version: 1,
    tracker: { kind: "fs", dir: "reports" },
    roles: { implementer: { tag: "AGENT", emoji: "🔁", maxInstances: 2, worktree: true }, review: { tag: "REVIEW", emoji: "🕵️", worktree: true } },
    prefixes: {},
    statuses: [{ id: "open" }],
    transitions: [],
    create: [],
    nextOwner: [],
    notify: { desktop: false },
    resources,
    worktrees: { dir: "../wts", ...worktrees },
  });
  writeFileSync(join(root, ".agents", "team.jsonc"), text);
  writeFileSync(join(root, "lock.txt"), "v1\n");
  git(root, "init", "-q", "-b", "trunk");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return { base, root, config: parseConfig(text) };
}

/** A checklist with one ticked, unfinished item: what a card needs to be taken. */
export const PLAN = [{ id: 1, text: "do it", todo: true, done: false, by: "director" }];

export const card = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `card ${id}`,
  status,
  by: "director",
  at: "2026-12-01T10:00:00Z",
  ...extra,
});
