// Blocks direct writes to the card tracker from bound sessions (and their subagents): cards change only through the
// team_card_* tools, which enforce the workflow and stamp by/at/note.
import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

const MUTATING_SHELL = /\b(mv|cp|rm|tee|truncate|sed\s+-i|perl\s+-i)\b/;
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function blockReason(trackerDir: string): string {
  return `team: card files change only through team_card_* tools (tracker: ${trackerDir})`;
}

/** `path` with symlinks resolved as far as it exists (a worktree's `reports` link points at the main checkout's). */
function realish(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realish(parent), basename(path));
  }
}

function inside(root: string, trackerAbs: string, target: string, unwrap: (p: string) => string): boolean {
  const path = realish(resolve(root, unwrap(target.trim())));
  const rel = relative(realish(trackerAbs), path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Paths an edit/write call targets: `path`, `paths`, and every `@@:open <path>` header of hashline input. */
function targets(input: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (typeof input.path === "string") out.push(input.path);
  if (Array.isArray(input.paths)) for (const p of input.paths) if (typeof p === "string") out.push(p);
  if (typeof input.input === "string") for (const m of input.input.matchAll(/^@@:open (.+)$/gm)) out.push(m[1]!);
  return out;
}

/**
 * The block reason when the call would change a card file directly, else undefined.
 * `root` is the session cwd (relative paths resolve against it), `trackerAbs` the tracker dir, absolute.
 */
export function checkToolCall(
  toolName: string,
  input: Record<string, unknown>,
  cwd: string,
  root: string,
  trackerDir: string,
  unwrap: (p: string) => string,
): string | undefined {
  const trackerAbs = resolve(root, trackerDir);
  if (toolName === "write" || toolName === "edit" || toolName === "ast_edit") {
    return targets(input).some((t) => inside(cwd, trackerAbs, t, unwrap)) ? blockReason(trackerDir) : undefined;
  }
  if (toolName === "bash" && typeof input.command === "string") {
    const command = input.command;
    const dirs = [trackerDir.replace(/\/+$/, ""), trackerAbs];
    if (!dirs.some((d) => command.includes(d))) return undefined;
    // A redirect whose target lies in the tracker (`> reports/cards/open/X.json`), or a mutating command naming it.
    const redirect = new RegExp(`>>?\\s*['"]?[^\\s'"]*(${dirs.map(escapeRegex).join("|")})`);
    return MUTATING_SHELL.test(command) || redirect.test(command) ? blockReason(trackerDir) : undefined;
  }
  return undefined;
}
