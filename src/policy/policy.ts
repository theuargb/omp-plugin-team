// Machine policy: decides per bash command whether the actor may run it and which resource locks it runs under.
// Pure; the hub evaluates it on every bash call (rules hot-reload with team.jsonc).
import { OWNER } from "../config/load.ts";
import type { CompiledConfig } from "../config/schema.ts";
import type { LockSpec } from "../locks/locks.ts";

export interface PolicyActor {
  /** Role name, or "owner" for sessions bound to no role. */
  role: string;
  instance: number;
  label: string;
  /** A subagent of the session. */
  sub: boolean;
}

export type PolicyDecision = { action: "allow" } | { action: "block"; reason: string } | { action: "lock"; resources: string[] };

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=\S*\s*/;
const WRAPPERS = [/^timeout\s+(-\S+\s+)*\S+\s+/, /^nice\s+(-n\s+\S+\s+|-\d+\s+)?/, /^(nohup|env|command|exec)\s+/];
const LOCK_WRAPPER = /^(omp-team|'[^']*'\s+'[^']*cli\.ts')\s+lock\s+.*?\s--\s+/;

/** One simple command without leading `VAR=value`, `timeout`/`nice`/`nohup`/`env`/`command`/`exec` or a lock wrapper. */
export function normalizeSegment(segment: string): string {
  let s = segment.trim();
  for (let changed = true; changed; ) {
    changed = false;
    for (const re of [ASSIGNMENT, ...WRAPPERS, LOCK_WRAPPER]) {
      const m = re.exec(s);
      if (m) {
        s = s.slice(m[0].length).trimStart();
        changed = true;
      }
    }
  }
  return s;
}

/** The simple commands of a command line (split on `&&`, `||`, `;`, `|`, newlines; quote-unaware). */
export function commandSegments(command: string): string[] {
  return command
    .split(/&&|\|\||[;|\n]/)
    .map(normalizeSegment)
    .filter((s) => s !== "");
}

export function decide(config: CompiledConfig, actor: PolicyActor, command: string): PolicyDecision {
  const exempt = actor.role === OWNER && config.ownerPolicy === "allow";
  const locks = new Set<string>();
  for (const segment of commandSegments(command)) {
    const rule = config.policy.find((r) => r.match.test(segment) && !r.unless?.test(segment));
    if (!rule) continue;
    const denied = (rule.allow !== undefined && !rule.allow.has(actor.role)) || (rule.mainOnly && actor.sub);
    if (denied && !exempt) {
      const fallback = `\`${segment}\` is reserved for ${rule.allow ? [...rule.allow].join(", ") || "nobody" : "main sessions"}${rule.mainOnly ? " (main session only)" : ""}`;
      return { action: "block", reason: `team: policy: ${rule.reason ?? fallback} (policy[${rule.index}])` };
    }
    if (rule.lock) locks.add(rule.lock);
  }
  return locks.size ? { action: "lock", resources: [...locks].sort() } : { action: "allow" };
}

export const shellQuote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** `command` wrapped so it runs under the given locks via `omp-team lock`. */
export function lockCommand(specs: LockSpec[], label: string, root: string, command: string, bunPath: string, cliPath: string): string {
  return `${shellQuote(bunPath)} ${shellQuote(cliPath)} lock --specs ${shellQuote(JSON.stringify(specs))} --root ${shellQuote(root)} --label ${shellQuote(label)} -- bash -c ${shellQuote(command)}`;
}

/** True when the command already runs under `omp-team lock`. */
export function isLockWrapped(command: string, bunPath: string, cliPath: string): boolean {
  const c = command.trimStart();
  return c.startsWith(`${shellQuote(bunPath)} ${shellQuote(cliPath)} lock `) || c.startsWith("omp-team lock ");
}
