// Session titles of bound sessions: `<emoji> <TAG>[#N]: <topic>`. The title only shows the role; the role itself is
// bound at launch (--team-role / OMP_TEAM_ROLE / session entry) and never read back from the title.
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

/** A leading role-like prefix (`🕵️ REVIEW: `, `🔁 AGENT#2: `), ours or a stale one. */
const ROLE_PREFIX = /^\S+\s+[A-Z][A-Z0-9]*(#\d+)?:\s*/;
const MAX_TOPIC = 60;

export function placeholderTitle(prefix: string, role: string): string {
  return `${prefix}: ${role} session`;
}

/** The title with `prefix` in front: replaces a role-like prefix, else prepends. */
export function withPrefix(prefix: string, name: string | undefined, role: string): string {
  if (!name?.trim()) return placeholderTitle(prefix, role);
  if (name.startsWith(`${prefix}: `)) return name;
  return `${prefix}: ${name.replace(ROLE_PREFIX, "")}`;
}

export async function applyTitle(pi: ExtensionAPI, prefix: string, role: string): Promise<void> {
  const current = pi.getSessionName();
  const next = withPrefix(prefix, current, role);
  if (next !== current) await pi.setSessionName(next);
}

/** On user input: replace the placeholder with the first line of the prompt; restore a dropped prefix. */
export async function titleOnInput(pi: ExtensionAPI, prefix: string, role: string, text: string): Promise<void> {
  const current = pi.getSessionName();
  if (current === undefined || current === placeholderTitle(prefix, role)) {
    const topic = text.split("\n").find((line) => line.trim())?.trim().slice(0, MAX_TOPIC);
    if (topic) await pi.setSessionName(`${prefix}: ${topic}`);
    return;
  }
  await applyTitle(pi, prefix, role);
}
