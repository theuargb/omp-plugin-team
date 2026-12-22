// `@` tags in a chat message: who the owner's text names. Pure, used by the board client.

export interface Taggable {
  name: string;
  maxInstances: number;
}

/** Every session that is running. */
export const EVERYONE = "all";

const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
// Not in the middle of a word or a path (`me@review.com`, `@review/ui`).
const TAG = /(?<![\w@./#-])@([a-z0-9]+(?:-[a-z0-9]+)*)(?:#(\d+))?(?![\w#]|[-./@]\w)/gi;

/** The tagged recipients in order of appearance: `review`, `implementer#2`, `all`. Unknown names are plain text. */
export function parseMentions(text: string, roles: Taggable[]): string[] {
  const out = new Set<string>();
  for (const [, name, number] of text.replace(CODE, (code) => " ".repeat(code.length)).matchAll(TAG)) {
    const tag = name!.toLowerCase();
    if (tag === EVERYONE && number === undefined) {
      out.add(EVERYONE);
      continue;
    }
    const role = roles.find((r) => r.name === tag);
    if (!role) continue;
    if (number === undefined) out.add(role.name);
    else if (Number(number) >= 1 && Number(number) <= role.maxInstances) out.add(role.maxInstances > 1 ? `${role.name}#${Number(number)}` : role.name);
  }
  return [...out];
}

/** The tag being typed at the caret: where its `@` is and what follows it. */
export function tagAt(text: string, caret: number): { start: number; query: string } | undefined {
  const m = /(?:^|[\s(,])@([\w#-]*)$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[1]!.length - 1, query: m[1]!.toLowerCase() } : undefined;
}
