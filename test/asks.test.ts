import { afterAll, expect, test } from "bun:test";
import { HubClient } from "../src/client/hub-client.ts";
import { Daemon } from "../src/hub/daemon.ts";
import { Hub, type BoardData } from "../src/hub/hub.ts";
import { guarded, handleBoardRequest, handleDaemonSocket } from "../src/hub/server.ts";
import type { AskReply } from "../src/shared/protocol.ts";
import { fixtureRoot } from "./helpers.ts";
import { runFixture } from "./sdk-fixture.ts";

test("native ask resumes the same turn, including local, remote, steering and lease races", () => runFixture("ask-runtime.ts"), 30000);

const root = fixtureRoot();
const client = new HubClient(root);
const hub = new Hub(root, { persist: false });
const daemon = new Daemon({ version: hub.version });
const project = daemon.add(hub).id;
const socket = Bun.serve({ unix: client.socket, fetch: guarded((r) => handleDaemonSocket(daemon, r)) });
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: guarded((r) => handleBoardRequest(daemon, r, async () => new Response())) });
const base = `${server.url}api/p/${project}`;
const register = (role: string) => hub.register({ role, sessionId: role, pid: process.pid, busySince: new Date().toISOString() }).key;
const review = register("review");
const qa = register("qa");
const board = async () => await (await fetch(`${base}/board`)).json() as BoardData;
const answer = (id: string, decision: unknown, origin = true) => fetch(`${base}/asks/${id}/answer`, {
  method: "POST", headers: origin ? { origin: server.url.origin } : {}, body: JSON.stringify(decision),
});
const cancel = { action: "cancel" } as const;
const settle = (id: string, accepted: boolean) => client.post(`/sessions/${review}/ask/settle`, { id, accepted });
const form = `<form><p>Pick one</p><script>alert(1)</script><img src="https://example.org/private.png" alt="preview">
<label><input type="radio" name="v" value="a" checked>Alpha</label><label><input type="radio" name="v" value="b" disabled>Beta</label>
<input type="hidden" name="hidden" value="secret"><label>Count<input type="number" name="count"></label><textarea name="memo"></textarea>
<label><input type="checkbox" name="flags" value="x">X</label><label><input type="checkbox" name="flags" value="y">Y</label>
<select multiple name="list"><option>Dog</option><option>Cat</option></select></form>`;
const wait = (id: string, html = form, key = review, signal?: AbortSignal) => client.post<AskReply>(`/sessions/${key}/ask`, { id, html }, signal);
function change() {
  const { promise, resolve } = Promise.withResolvers<void>();
  const off = hub.onChange(() => { off(); resolve(); });
  return promise;
}
afterAll(async () => { await socket.stop(true); await server.stop(true); });

test("SSE publishes a safe projection, validates before claim, and confirms exactly one answer", async () => {
  const stream = (await fetch(`${server.url}api/events`)).body!.getReader();
  await stream.read();
  const reply = wait("one");
  expect(new TextDecoder().decode((await stream.read()).value)).toContain("event: change");
  const snapshot = await board();
  const ask = snapshot.asks[0];
  expect(ask).toMatchObject({ label: "review", hasMedia: true, id: "one" });
  expect(ask.fields[0]).toMatchObject({ kind: "choice", context: expect.stringContaining("preview"), options: [{ label: "Alpha", checked: true }, { label: "Beta", disabled: true }] });
  expect(JSON.stringify(ask)).not.toMatch(/alert|example.org|secret|hidden|<img/);
  expect(JSON.stringify(hub.who())).not.toContain("Alpha");
  expect(hub.who().sessions.find((s) => s.label === "review")?.busy).toBe(true);
  expect((await answer("one", cancel, false)).status).toBe(403);
  expect((await answer("bad", cancel)).status).toBe(409);
  const rest = [{ kind: "text", text: "42" }, { kind: "text", text: "notes" }, { kind: "choice", checked: [1], other: "z" }, { kind: "choice", checked: [1, 0] }];
  const submit = (first: unknown) => answer("one", { action: "submit", inputs: [first, ...rest] });
  for (const bad of [{ checked: [1] }, { checked: [0, 0] }, { checked: [3] }, { checked: [0], other: "z" }, { checked: [], notes: [{ index: 0, text: "bad" }] }]) {
    expect((await submit({ kind: "choice", ...bad })).status).toBe(400);
  }
  expect((await answer("one", { action: "submit", data: { v: "injected" } })).status).toBe(400);
  const owner = submit({ kind: "choice", checked: [0], notes: [{ index: 0, text: "why" }] });
  expect(await reply).toMatchObject({ action: "submit", data: { v: "a", count: 42, memo: "notes", flags: ["y", "z"], list: ["Dog", "Cat"], hidden: "secret" },
    notes: [{ name: "v", option: "Alpha", value: "a", text: "why" }] });
  expect((await answer("one", cancel)).status).toBe(409);
  await settle("one", true);
  expect(await (await owner).json()).toEqual({ detail: "Answer delivered" });
  expect(new TextDecoder().decode((await stream.read()).value)).toContain("event: change");
  await stream.cancel();
  expect((await board()).asks).toEqual([]);
  expect(hub.inbox.all()).toEqual([]);
  expect((await answer("one", cancel)).status).toBe(409);
});

test("cards keep typed verdicts, skipped notes, and a local winner rejects a board proposal", async () => {
  const opened = change();
  const reply = wait("deck", '<form><p>Review</p><booldeck yes="Fix" no="Ignore"><card name="a">A</card><card name="b">B</card><card name="c">C</card></booldeck></form>');
  await opened;
  const owner = answer("deck", { action: "submit", inputs: [true, false, null].map((verdict) => ({ kind: "card", verdict, note: "note" })) });
  expect(await reply).toEqual({ action: "submit", data: { a: true, b: false }, notes: [
    { name: "a", question: "A", option: "Fix", value: true, text: "note" }, { name: "b", question: "B", option: "Ignore", value: false, text: "note" },
    { name: "c", question: "C", option: "Skip", text: "note" },
  ] });
  await settle("deck", false);
  expect((await owner).status).toBe(409);
});

test("invalid forms, collisions, aborts, stale settles, replacement and sweep are isolated by presentation", async () => {
  await expect(wait("invalid", "<form></form>")).rejects.toMatchObject({ status: 400 });
  const opened = change();
  const abort = new AbortController();
  const first = wait("a", form, review, abort.signal).catch((e) => e);
  await opened;
  await expect(wait("a", form, qa)).rejects.toMatchObject({ status: 409 });
  await expect(wait("b")).rejects.toMatchObject({ status: 409 });
  const other = hub.waitAsk(qa, "b", form, new AbortController().signal).catch((e) => e);
  expect((await board()).asks.map((a) => a.id)).toEqual(["a", "b"]);
  const removed = change();
  abort.abort();
  await first;
  await removed;
  const next = hub.waitAsk(review, "c", form, new AbortController().signal);
  await settle("a", false);
  expect((await board()).asks.map((a) => a.id)).toEqual(["b", "c"]);
  const owner = answer("c", cancel);
  expect(await next).toEqual(cancel);
  register("review");
  expect((await owner).status).toBe(409);
  hub.sessions.sweep(Date.now() + 61000);
  expect(await other).toMatchObject({ status: 409 });
  expect((await board()).asks).toEqual([]);
});
