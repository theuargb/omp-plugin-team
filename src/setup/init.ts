// First-time project setup (`omp-team init`, also driven by `/team init` in omp): writes .agents/team.jsonc from a
// preset, creates missing role prompt files, git-ignores the hub state dir and checks the existing card tree.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyEdits, modify } from "jsonc-parser";
import { parseConfig } from "../config/load.ts";
import type { CompiledConfig } from "../config/schema.ts";
import { CONFIG_FILE } from "../shared/paths.ts";
import { createFsTracker } from "../tracker/fs.ts";
import { TrackerError } from "../tracker/types.ts";

export const PRESETS = {
  small: "4 roles: director, implementer×2, review, qa",
  solo: "2 roles: implementer, review; the owner files cards on the board",
} as const;
export type Preset = keyof typeof PRESETS;

export const PLUGIN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export interface InitOptions {
  root: string;
  preset: Preset;
  trackerDir?: string;
  /** maxInstances of the `implementer` role, when the preset has one. */
  implementers?: number;
  boardPort?: number;
  force?: boolean;
}

export interface InitReport {
  configFile: string;
  config: CompiledConfig;
  promptsCreated: string[];
  promptsKept: string[];
  gitignore: "added" | "present" | "no-git";
  cards: { total: number; byStatus: Record<string, number> } | { error: string };
}

export function presetText(preset: Preset): string {
  return readFileSync(join(PLUGIN_DIR, "presets", `${preset}.jsonc`), "utf8");
}

/** The preset text with the wizard's answers applied (comments and layout kept). */
export function renderConfig(options: InitOptions): string {
  let text = presetText(options.preset);
  const fmt = { formattingOptions: { insertSpaces: true, tabSize: 2 } };
  if (options.trackerDir) text = applyEdits(text, modify(text, ["tracker", "dir"], options.trackerDir, fmt));
  if (options.implementers !== undefined && /"implementer"\s*:/.test(text)) {
    text = applyEdits(text, modify(text, ["roles", "implementer", "maxInstances"], options.implementers, fmt));
  }
  if (options.boardPort !== undefined) text = applyEdits(text, modify(text, ["board", "port"], options.boardPort, fmt));
  return text;
}

function promptStub(config: CompiledConfig, role: string): string {
  const def = config.roles.get(role)!;
  return [
    `# ${def.emoji} ${def.tag} — ${role}`,
    "",
    def.description ?? "",
    "",
    "## Your job",
    "",
    `Write here what the ${role} owns, what it never does, how it works through its queue and what it reports to the owner.`,
    "The team contract (roles, statuses, the moves you may make, message verbs) is added to your system prompt",
    "automatically from .agents/team.jsonc; do not repeat it here.",
    "",
  ].join("\n");
}

function gitRoot(dir: string): string | undefined {
  const out = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8" });
  return out.status === 0 ? out.stdout.trim() : undefined;
}

/** Adds `<stateDir>/` to the repo's .gitignore unless git already ignores it. */
function ignoreStateDir(root: string, state: string): InitReport["gitignore"] {
  const repo = gitRoot(root);
  if (!repo) return "no-git";
  const probe = join(resolve(root, state), "hub.pid");
  if (spawnSync("git", ["check-ignore", "-q", probe], { cwd: root }).status === 0) return "present";
  const file = join(root, ".gitignore");
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  writeFileSync(file, `${current}${current && !current.endsWith("\n") ? "\n" : ""}${state.replace(/\/+$/, "")}/\n`);
  return "added";
}

export async function countCards(root: string, config: CompiledConfig): Promise<InitReport["cards"]> {
  try {
    const cards = await createFsTracker(root, config).list();
    const byStatus: Record<string, number> = {};
    for (const c of cards) byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
    return { total: cards.length, byStatus };
  } catch (error) {
    if (error instanceof TrackerError) return { error: error.message };
    throw error;
  }
}

export async function runInit(options: InitOptions): Promise<InitReport> {
  const root = resolve(options.root);
  const configFile = join(root, CONFIG_FILE);
  if (existsSync(configFile) && !options.force) throw new Error(`${configFile} exists (use --force to overwrite)`);
  const text = renderConfig(options);
  const config = parseConfig(text, configFile);

  mkdirSync(dirname(configFile), { recursive: true });
  writeFileSync(configFile, text);

  const promptsCreated: string[] = [];
  const promptsKept: string[] = [];
  for (const def of config.roles.values()) {
    if (!def.prompt) continue;
    const file = resolve(root, def.prompt);
    if (existsSync(file)) {
      promptsKept.push(def.prompt);
      continue;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, promptStub(config, def.name));
    promptsCreated.push(def.prompt);
  }

  mkdirSync(resolve(root, config.trackerDir), { recursive: true });
  const gitignore = ignoreStateDir(root, config.stateDir ?? ".team");
  return { configFile, config, promptsCreated, promptsKept, gitignore, cards: await countCards(root, config) };
}

export function formatReport(report: InitReport, preset: Preset): string {
  const { config } = report;
  const cards =
    "error" in report.cards
      ? `tracker: ${config.trackerDir} — BROKEN: ${report.cards.error}\n  fix the card tree (or the statuses/prefixes in team.jsonc), then run: omp-team doctor`
      : `tracker: ${config.trackerDir} — ${report.cards.total} cards${
          report.cards.total ? ` (${Object.entries(report.cards.byStatus).map(([s, n]) => `${s} ${n}`).join(", ")})` : ""
        }`;
  const roles = [...config.roles.values()].map((r) => `${r.emoji} ${r.tag}${r.maxInstances > 1 ? `×${r.maxInstances}` : ""}`).join("  ");
  const first = [...config.roles.keys()][0];
  return [
    `omp-team: wrote ${report.configFile} (preset ${preset})`,
    `  roles: ${roles}`,
    `  prompts: ${report.promptsCreated.length ? `created ${report.promptsCreated.join(", ")}` : "none created"}${report.promptsKept.length ? `; kept ${report.promptsKept.length} existing` : ""}`,
    `  ${cards}`,
    `  .gitignore: ${report.gitignore === "added" ? `added ${config.stateDir ?? ".team"}/` : report.gitignore === "present" ? "state dir already ignored" : "not a git repo"}`,
    "",
    "Next:",
    `  1. install the plugin once per machine: omp plugin link ${PLUGIN_DIR}   (restart running omp sessions)`,
    `  2. start role sessions, one terminal each: omp-team start ${first}   (= OMP_TEAM_ROLE=${first} omp)`,
    "     or bind a running session: /team role <role>",
    "  3. the owner's board: omp-team board",
    "  4. edit role prompts in .agents/prompts/ and rules in .agents/team.jsonc — the hub reloads them live",
  ].join("\n");
}
