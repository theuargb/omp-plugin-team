// The board API of a real hub process: live feed, card history, prompts, reports, session start.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SourceEntry, SourcePage } from "../src/hub/sources.ts";
import { card, fixtureRoot, spawnHub } from "./helpers.ts";

let root: string;
let base: string;
let project: string;
let proc: ReturnType<typeof Bun.spawn>;

async function api<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}api/p/${project}/${path}`, {
    method,
    headers: { origin: base.replace(/\/$/, ""), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as T };
}

/** Polls the hub's state (it ticks every 2 s in its own process); fake timers cannot drive another process. */
async function until<T>(read: () => Promise<T | undefined>, ms = 5000): Promise<T | undefined> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined || Date.now() > deadline) return value;
    await Bun.sleep(100);
  }
}

beforeAll(async () => {
  root = fixtureRoot([card("T-0001", "open"), card("T-0002", "open"), card("R-0001", "handed-off", { by: "implementer" })]);
  mkdirSync(join(root, ".agents", "prompts"), { recursive: true });
  writeFileSync(join(root, ".agents", "prompts", "agent-review.md"), "# review\n");
  mkdirSync(join(root, "reports", "e2e"), { recursive: true });
  const runs = [
    { uuid: "u1", name: "older", timestamp: 1000, testResults: { a: { status: "passed", fullName: "a ok" } } },
    { uuid: "u2", name: "newer", timestamp: 2000, testResults: { a: { status: "passed" }, b: { status: "failed", fullName: "checkout pays" } } },
  ];
  writeFileSync(join(root, "reports", "e2e", "history.jsonl"), runs.map((r) => JSON.stringify(r)).join("\n") + "\n");
  ({ proc, board: base, project } = await spawnHub(root));
});

afterAll(() => {
  proc.kill();
});

describe("board API", () => {
  test("Sources lists hidden folders and reads full text across UTF-8 page boundaries", async () => {
    const dir = join(root, ".source");
    mkdirSync(dir);
    const text = "x".repeat(128 * 1024 - 1) + "猫\nlast line";
    writeFileSync(join(dir, "a #?.ts"), text);
    expect((await api<SourceEntry[]>("GET", "sources")).json).toContainEqual({ name: ".source", kind: "folder" });
    expect((await api<SourceEntry[]>("GET", "sources?path=.source")).json).toEqual([{ name: "a #?.ts", kind: "file" }]);
    const path = `sources?file&path=${encodeURIComponent(".source/a #?.ts")}`;
    const first = (await api<SourcePage>("GET", path)).json;
    const last = (await api<SourcePage>("GET", `${path}&offset=${first.next}`)).json;
    expect(`${first.text}${last.text}`).toBe(text);
    expect(last.next).toBeNull();
    writeFileSync(join(dir, "binary"), Buffer.from([0, 1]));
    expect((await api("GET", "sources?file&path=.source/binary")).json.text).toBeNull();
  });

  test("Sources refuses writes, traversal and links to files or folders", async () => {
    symlinkSync(root, join(root, "alias"));
    symlinkSync(join(root, ".agents/team.jsonc"), join(root, "config-link"));
    for (const path of ["../outside", "/etc/passwd", "alias/.agents/team.jsonc", "config-link"]) {
      expect([400, 403]).toContain((await api("GET", `sources?file&path=${encodeURIComponent(path)}`)).status);
    }
    expect((await api("GET", "sources?path=alias")).status).toBe(403);
    expect((await api("POST", "sources?file&path=.agents/team.jsonc", { text: "" })).status).toBe(404);
    expect((await fetch(`${base}api/p/${project}/sources`, { headers: { origin: "https://example.org" } })).status).toBe(403);
  });
  test("the live feed sends a change on connect and after a message", async () => {
    const abort = new AbortController();
    const res = await fetch(`${base}api/events`, { signal: abort.signal });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const changes = () => (text.match(/event: change/g) ?? []).length;
    while (changes() < 1) text += decoder.decode((await reader.read()).value);
    await api("POST", "send", { to: "review", text: "x" });
    const deadline = Date.now() + 2000;
    while (changes() < 2 && Date.now() < deadline) text += decoder.decode((await reader.read()).value);
    abort.abort();
    expect(changes()).toBeGreaterThanOrEqual(2);
  });

  test("an owner move shows in the card history", async () => {
    const moved = await api("POST", "cards/move", { id: "T-0001", to: "in-progress", note: "owner: try it" });
    expect(moved.status).toBe(200);
    const history = await api("GET", "cards/T-0001/history");
    expect((history.json.events as Record<string, unknown>[])[0]).toMatchObject({ op: "move", from: "open", to: "in-progress", actor: "owner", note: "owner: try it" });
  });

  test("a card file moved by hand is recorded as external", async () => {
    const cards = join(root, "reports", "cards");
    mkdirSync(join(cards, "low"), { recursive: true });
    const body = JSON.parse(readFileSync(join(cards, "open", "T-0002.json"), "utf8")) as Record<string, unknown>;
    writeFileSync(join(cards, "open", "T-0002.json"), JSON.stringify({ ...body, by: "director", at: "2026-12-02T10:00:00Z", note: "by hand" }, null, 2) + "\n");
    renameSync(join(cards, "open", "T-0002.json"), join(cards, "low", "T-0002.json"));
    const event = await until(async () => {
      const events = (await api("GET", "cards/T-0002/history")).json.events as Record<string, unknown>[];
      return events.find((e) => e.op === "external");
    });
    expect(event).toMatchObject({ op: "external", actor: "director", from: "open", to: "low", note: "by hand" });
  });

  test("prompt saves refuse stale writes and paths outside the prompts", async () => {
    const list = (await api("GET", "prompts")).json.prompts as { path: string; roles: string[]; mtime: number }[];
    const review = list.find((p) => p.path === ".agents/prompts/agent-review.md")!;
    expect(review.roles).toEqual(["review"]);
    const stale = await api("POST", "prompts/save", { path: review.path, text: "x", expectMtime: review.mtime - 1000 });
    expect(stale.status).toBe(409);
    expect(String(stale.json.error)).toContain("changed on disk");
    const outside = await api("POST", "prompts/save", { path: "../x.md", text: "x", expectMtime: null });
    expect(outside.status).toBe(400);
    const saved = await api("POST", "prompts/save", { path: review.path, text: "# review v2\n", expectMtime: review.mtime });
    expect(saved.status).toBe(200);
    expect(readFileSync(join(root, review.path), "utf8")).toBe("# review v2\n");
    expect((saved.json.prompt as { mtime: number }).mtime).toBe(Math.floor(statSync(join(root, review.path)).mtimeMs));
  });

  test("reports list runs newest first with failing tests", async () => {
    const runs = (await api("GET", "reports/e2e")).json.runs as { name: string; failing: string[]; counts: Record<string, number> }[];
    expect(runs.map((r) => r.name)).toEqual(["newer", "older"]);
    expect(runs[0]).toMatchObject({ failing: ["checkout pays"], counts: { passed: 1, failed: 1 } });
    expect((await api("GET", "reports/nope")).status).toBe(404);
  });

  test("a files report lists its matching files newest first and serves them, nothing outside it", async () => {
    const dir = join(root, "reports", "review");
    mkdirSync(join(dir, "reviews"), { recursive: true });
    writeFileSync(join(dir, "reviews", "old.md"), "# old\n");
    writeFileSync(join(dir, "new.md"), "# new\n");
    writeFileSync(join(dir, "state.json"), "{}");
    utimesSync(join(dir, "reviews", "old.md"), new Date("2026-12-01"), new Date("2026-12-01"));
    const files = (await api("GET", "reports/reviews")).json.files as { path: string }[];
    expect(files.map((f) => f.path)).toEqual(["new.md", "reviews/old.md"]);
    const file = await fetch(`${base}api/p/${project}/reports/reviews/file?path=${encodeURIComponent("reviews/old.md")}`);
    expect(await file.text()).toBe("# old\n");
    expect((await fetch(`${base}api/p/${project}/reports/reviews/file?path=state.json`)).status).toBe(404);
    expect((await fetch(`${base}api/p/${project}/reports/reviews/file?path=${encodeURIComponent("../cards/x.md")}`)).status).toBe(400);
  });

  test("starting a session for an unknown role is refused", async () => {
    const r = await api("POST", "sessions/start", { role: "nope" });
    expect(r.status).toBe(404);
  });

  test("a card move leads the activity feed", async () => {
    expect((await api("POST", "cards/move", { id: "T-0001", to: "open", note: "owner: back" })).status).toBe(200);
    const items = (await api("GET", "activity")).json.items as { kind: string; ref?: string; action: string }[];
    expect(items[0]).toMatchObject({ kind: "card", ref: "T-0001" });
    expect(items[0]!.action).toBe("moved in-progress → open");
  });

  test("the board carries the workflow graph and one crew slot per role instance", async () => {
    const board = (await api("GET", "board")).json as {
      workflow: { transitions: unknown[] };
      crew: { label: string; role: string }[];
      roles: { name: string; maxInstances: number }[];
    };
    expect(board.workflow.transitions.length).toBeGreaterThan(0);
    expect(board.crew.length).toBe(board.roles.reduce((n, r) => n + r.maxInstances, 0));
    expect(board.crew.every((s) => s.label.length > 0)).toBe(true);
  });
});

describe("board page", () => {
  test(
    "serves the client app on every route, its assets, and 404s for unknown files",
    async () => {
      for (const path of ["", "cards/T-0001"]) {
        const res = await fetch(`${base}${path}`);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("text/html");
        const html = await res.text();
        expect(html).toContain('<div id="root">');
        const js = html.match(/src="(\/[^"]+\.js)"/)?.[1];
        const css = html.match(/<link[^>]+href="(\/[^"]+\.css)"/)?.[1];
        expect((await fetch(`${base}${js!.slice(1)}`)).headers.get("content-type")).toContain("javascript");
        const sheet = await fetch(`${base}${css!.slice(1)}`);
        expect(sheet.status).toBe(200);
        expect(await sheet.text()).toContain("--primary");
      }
      expect((await fetch(`${base}nope.js`)).status).toBe(404);
      const api404 = await fetch(`${base}api/nope`);
      expect(api404.status).toBe(404);
      expect(await api404.json()).toHaveProperty("error");
    },
    30_000,
  );
});
