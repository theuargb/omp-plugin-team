// Prompt files for the board's agent pane (Prompt tab): every .agents/prompts/*.md plus each role's configured `prompt`.
// Saves are refused when the file changed on disk since the board read it.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { CompiledConfig } from "../config/schema.ts";
import { HttpError } from "./errors.ts";

const PROMPTS_DIR = join(".agents", "prompts");

export interface PromptFile {
  /** Root-relative path. */
  path: string;
  /** Roles whose contract includes the file. */
  roles: string[];
  /** The team's handbook, part of every contract. */
  handbook: boolean;
  missing: boolean;
  bytes: number;
  mtime: number;
  text: string;
}

const norm = (root: string, path: string) => relative(root, resolve(root, path));

function rolesByPath(config: CompiledConfig, root: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const def of config.roles.values()) {
    if (!def.prompt) continue;
    const path = norm(root, def.prompt);
    out.set(path, [...(out.get(path) ?? []), def.name]);
  }
  if (config.handbook) {
    const path = norm(root, config.handbook);
    out.set(path, [...new Set([...(out.get(path) ?? []), ...config.roles.keys()])]);
  }
  return out;
}

function entry(config: CompiledConfig, root: string, path: string, roles: string[]): PromptFile {
  const abs = resolve(root, path);
  const handbook = !!config.handbook && norm(root, config.handbook) === path;
  if (!existsSync(abs)) return { path, roles, handbook, missing: true, bytes: 0, mtime: 0, text: "" };
  const info = statSync(abs);
  return { path, roles, handbook, missing: false, bytes: info.size, mtime: Math.floor(info.mtimeMs), text: readFileSync(abs, "utf8") };
}

export function listPrompts(config: CompiledConfig, root: string): PromptFile[] {
  const roles = rolesByPath(config, root);
  const paths = new Set(roles.keys());
  try {
    for (const name of readdirSync(resolve(root, PROMPTS_DIR))) if (name.endsWith(".md")) paths.add(join(PROMPTS_DIR, name));
  } catch {
    // no prompts dir
  }
  return [...paths].sort().map((path) => entry(config, root, path, roles.get(path) ?? []));
}

/** `expectMtime` null = create a new file. */
export function savePrompt(config: CompiledConfig, root: string, path: string, text: string, expectMtime: number | null): PromptFile {
  const rel = norm(root, path);
  const roles = rolesByPath(config, root);
  const inPromptsDir = dirname(rel) === PROMPTS_DIR && /^[\w.-]+\.md$/.test(basename(rel)) && !basename(rel).startsWith(".");
  if (rel.startsWith("..") || isAbsolute(rel) || !rel.endsWith(".md") || !(inPromptsDir || roles.has(rel))) {
    throw new HttpError(400, `team: not a prompt file: ${path}`);
  }
  const abs = resolve(root, rel);
  const exists = existsSync(abs);
  if (expectMtime === null) {
    if (exists) throw new HttpError(409, `team: ${rel} already exists`);
    mkdirSync(dirname(abs), { recursive: true });
  } else if (!exists || Math.floor(statSync(abs).mtimeMs) !== expectMtime) {
    throw new HttpError(409, `team: ${rel} changed on disk since you opened it; reload`);
  }
  writeFileSync(abs, text);
  return entry(config, root, rel, roles.get(rel) ?? []);
}
