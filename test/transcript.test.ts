// Turns and file edits read back from omp session files: folding, paging from the end, growth, replacement.
import { beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transcript, type TranscriptItem } from "../src/hub/transcript.ts";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
let dir: string;
let file: string;
let seq = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omp-team-transcript-"));
  file = join(dir, "s.jsonl");
  mkdirSync(join(dir, "s"));
});

const line = (second: number, message: Record<string, unknown>) =>
  JSON.stringify({ type: "message", id: `e${seq++}`, parentId: null, timestamp: new Date(T0 + second * 1000).toISOString(), message }) + "\n";
const says = (second: number, text: string, stopReason = "stop", extra = {}) =>
  line(second, { role: "assistant", content: [{ type: "thinking", thinking: "secret plan" }, ...(text ? [{ type: "text", text }] : [])], stopReason, ...extra });
const user = (second: number, text: string) => line(second, { role: "user", content: [{ type: "text", text }] });
const result = (second: number, size: number) => line(second, { role: "toolResult", content: [{ type: "text", text: "x".repeat(size) }] });
const change = (second: number, path: string, edit: unknown, tool = "edit") => JSON.stringify({ type: "change", at: T0 + second * 1000, agent: "Main", tool, path, edit }) + "\n";
const open = async () => {
  const t = new Transcript(file, "/wt", "/root");
  await t.refresh();
  while (!t.complete) await t.extend();
  return t;
};
const turns = (items: TranscriptItem[]) => items.flatMap((i) => (i.kind === "turn" ? [i.turn] : []));

describe("transcript", () => {
  test("one turn keeps its last text and every earlier one whole; thinking never shows", async () => {
    writeFileSync(file, says(1, "looking\n\nat it", "toolUse") + result(2, 10) + says(3, "", "toolUse") + says(4, "fixing", "toolUse") + says(5, "done") + says(9, "next"));
    const [first, second] = turns((await open()).items());
    expect(first).toMatchObject({ text: "done", open: false, notes: [{ text: "looking\n\nat it" }, { text: "fixing" }] });
    expect(second).toMatchObject({ text: "next", notes: [] });
    expect(JSON.stringify([first, second])).not.toContain("secret plan");
  });

  test("an error omp retried past is no error; the one the turn ended on is", async () => {
    writeFileSync(file, says(1, "", "error", { errorMessage: "429" }) + says(2, "recovered") + says(3, "trying", "toolUse") + says(4, "", "error", { errorMessage: "overloaded" }));
    expect(turns((await open()).items()).map((t) => [t.text, t.error, t.open])).toEqual([
      ["recovered", undefined, false],
      ["trying", "overloaded", false],
    ]);
  });

  test("typed prompts are items; deliveries and injected prompts are not", async () => {
    writeFileSync(file, user(1, "[omp-team] Automated delivery; x") + says(2, "a") + user(3, "you were interrupted, retry") + user(4, "<system>x</system>") + says(5, "b"));
    const items = (await open()).items();
    expect(items.map((i) => (i.kind === "turn" ? i.turn.text : i.text))).toEqual(["a", "you were interrupted, retry", "b"]);
  });

  test("a running turn grows with the file; a torn last line waits for its rest", async () => {
    writeFileSync(file, says(1, "a") + says(2, "working", "toolUse"));
    const t = await open();
    expect(turns(t.items()).at(-1)).toMatchObject({ text: "working", open: true });
    const last = says(3, "finished");
    appendFileSync(file, last.slice(0, 80));
    await t.refresh();
    expect(turns(t.items()).at(-1)).toMatchObject({ text: "working", open: true });
    appendFileSync(file, last.slice(80));
    await t.refresh();
    expect(turns(t.items()).at(-1)).toMatchObject({ text: "finished", open: false, notes: [{ text: "working" }] });
  });

  test("reads back over chunk edges and lines longer than a chunk, and only shows whole turns", async () => {
    const blocks = Array.from({ length: 12 }, (_, i) => says(i * 10, `note ${i}`, "toolUse") + result(i * 10 + 1, i === 5 ? 2_500_000 : 300_000) + says(i * 10 + 2, `turn ${i}`));
    writeFileSync(file, blocks.join(""));
    const t = new Transcript(file, "/wt", "/root");
    await t.refresh();
    expect(t.complete).toBe(false);
    for (;;) {
      const loaded = turns(t.items());
      for (const turn of loaded) expect(turn.notes).toHaveLength(1);
      expect(t.items().every((i) => i.at > t.horizon)).toBe(true);
      if (t.complete) break;
      await t.extend();
    }
    expect(turns(t.items()).map((x) => x.text)).toEqual(Array.from({ length: 12 }, (_, i) => `turn ${i}`));
  });

  test("a replaced file is read anew; a missing one is reported", async () => {
    writeFileSync(file, says(1, "old") + says(2, "older"));
    const t = await open();
    writeFileSync(`${file}.new`, says(1, "compacted") + "x".repeat(5000) + "\n");
    renameSync(`${file}.new`, file);
    expect(await t.refresh()).toBe(true);
    while (!t.complete) await t.extend();
    expect(turns(t.items()).map((x) => x.text)).toEqual(["compacted"]);
    renameSync(file, `${file}.gone`);
    expect(await t.refresh()).toBe(false);
  });

  test("files go to the turn that changed them, with line counts, relative paths and their source link", async () => {
    writeFileSync(file, says(10, "first") + says(20, "second") + says(30, "running", "toolUse"));
    writeFileSync(
      join(dir, "s", "changes.jsonl"),
      change(5, "/wt/a.ts", [[1, 2, ["x"]], [9, 0, ["y", "z"]]]) +
        change(6, "/wt/a.ts", [[1, 1, []]]) +
        change(15, "/root/b.ts", "blob-key", "write") +
        change(16, "/wt/gen.ts", [[0, 0, ["g"]]], "bash") +
        change(40, "/elsewhere/c.ts", [[1, 1, ["c"]]]),
    );
    const [first, second, running] = turns((await open()).items());
    expect(first!.files).toEqual([{ path: "a.ts", source: undefined, added: 3, removed: 3, byCommand: false }]);
    expect(second!.files).toEqual([
      { path: "/root/b.ts", source: "b.ts", added: undefined, removed: undefined, byCommand: false },
      { path: "gen.ts", source: undefined, added: 1, removed: 0, byCommand: true },
    ]);
    expect(second!.commandFiles).toBe(1);
    expect(running!.files.map((f) => f.path)).toEqual(["/elsewhere/c.ts"]);
  });

  test("a rebase does not flood the turn: edits stay, command files are cut and counted", async () => {
    writeFileSync(file, says(10, "rebased"));
    writeFileSync(join(dir, "s", "changes.jsonl"), Array.from({ length: 300 }, (_, i) => change(5, `/wt/f${i}.ts`, [[0, 1, []]], "bash")).join("") + change(6, "/wt/z.ts", [[0, 1, []]]));
    const [turn] = turns((await open()).items());
    expect(turn!.files[0]!.path).toBe("z.ts");
    expect(turn!.files).toHaveLength(51);
    expect(turn!.commandFiles).toBe(300);
  });
});
