// The real hub process over its unix socket.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { HubClient, HubError } from "../src/client/hub-client.ts";
import { hubFiles, socketPath } from "../src/shared/paths.ts";
import type { Delivery, PolicyCheckResponse, RegisterResponse, SendResponse, WhoResponse } from "../src/shared/protocol.ts";
import { card, fixtureRoot } from "./helpers.ts";

const MAIN = join(import.meta.dir, "..", "src", "hub", "main.ts");
let root: string;
let client: HubClient;
let proc: ReturnType<typeof Bun.spawn>;

const register = (role: string, n: number) => client.post<RegisterResponse>("/sessions/register", { sessionId: `${role}-${n}`, pid: process.pid, role });
async function status(promise: Promise<unknown>): Promise<{ status: number; message: string }> {
  try {
    await promise;
    return { status: 200, message: "" };
  } catch (error) {
    if (error instanceof HubError) return { status: error.status, message: error.message };
    throw error;
  }
}

beforeAll(async () => {
  root = fixtureRoot([card("T-0001", "open"), card("R-0001", "handed-off", { by: "implementer" }), card("QA-0001", "open", { by: "qa" })]);
  client = new HubClient(root);
  proc = Bun.spawn(["bun", MAIN, "--root", root], { stdout: "ignore", stderr: "inherit" });
  for (let i = 0; i < 50 && !existsSync(socketPath(root)); i++) await Bun.sleep(100);
  await client.get("/health");
});

afterAll(() => {
  proc.kill();
});

describe("hub process", () => {
  test("instances are leased up to maxInstances", async () => {
    expect((await register("implementer", 1)).instance).toBe(1);
    expect((await register("implementer", 2)).instance).toBe(2);
    expect((await register("implementer", 3)).instance).toBe(3);
    expect(await status(register("implementer", 4))).toEqual({ status: 409, message: "team: all 3 implementer instances are taken" });
  });

  test("a session re-registering mid-turn (hub restart) stays busy since its turn began", async () => {
    const since = new Date(Date.now() - 240_000).toISOString();
    await client.post<RegisterResponse>("/sessions/register", { sessionId: "business-1", pid: process.pid, role: "business", busySince: since });
    const business = () => client.get<WhoResponse>("/who").then((w) => w.sessions.find((s) => s.label === "business"));
    expect(await business()).toMatchObject({ busy: true, busySince: since });
    const fresh = await client.post<RegisterResponse>("/sessions/register", { sessionId: "business-1", pid: process.pid, role: "business" });
    expect(await business()).toMatchObject({ busy: false });
    // Bash from a subagent may outlive the turn; bash from the main session proves a turn is running.
    await client.post<PolicyCheckResponse>("/policy/check", { key: fresh.key, command: "ls", sub: true });
    expect(await business()).toMatchObject({ busy: false });
    await client.post<PolicyCheckResponse>("/policy/check", { key: fresh.key, command: "ls" });
    expect(await business()).toMatchObject({ busy: true });
    // Every poll carries the session's turn state; a lost state post heals on the next poll.
    await client.get(`/sessions/${fresh.key}/poll?timeout=0&turn=`);
    expect(await business()).toMatchObject({ busy: false });
    await client.get(`/sessions/${fresh.key}/poll?timeout=0&turn=${encodeURIComponent(since)}`);
    expect(await business()).toMatchObject({ busy: true, busySince: since });
  });

  test("REVIEW from implementer reaches review's poll; TAG from implementer is refused", async () => {
    const impl = await register("implementer", 1); // same sessionId → replaces its own lease, keeps instance 1
    expect(impl.label).toBe("implementer#1");
    const review = await register("review", 1);
    const sent = await client.post<SendResponse>("/send", { key: impl.key, to: "review", verb: "REVIEW", text: "doc-links" });
    expect(sent.status).toBe("delivered");
    const polled = await client.get<{ deliveries: Delivery[] }>(`/sessions/${review.key}/poll?timeout=2000`);
    const message = polled.deliveries.find((d) => d.kind === "message");
    expect(message?.content.startsWith("[team] implementer#1 → review: REVIEW doc-links")).toBe(true);
    await client.post(`/sessions/${review.key}/ack`, { ids: polled.deliveries.map((d) => d.id) });

    const tag = await status(client.post("/send", { key: impl.key, to: "review", verb: "TAG", text: "x" }));
    expect(tag.status).toBe(400);
    expect(tag.message).toContain("only review send TAG");
  });

  test("a message to a role with no session is queued and delivered when one registers", async () => {
    const impl = await register("implementer", 1);
    const sent = await client.post<SendResponse>("/send", { key: impl.key, to: "qa", text: "please run" });
    expect(sent).toMatchObject({ status: "queued" });
    const qa = await register("qa", 1);
    const polled = await client.get<{ deliveries: Delivery[] }>(`/sessions/${qa.key}/poll?timeout=2000`);
    expect(polled.deliveries.map((d) => d.content)).toContainEqual(expect.stringContaining("please run"));
  });

  test("card moves enforce the workflow over the wire", async () => {
    const impl = await register("implementer", 1);
    const moved = await client.post<{ card: { status: string; by: string }; next: string }>("/cards/move", {
      key: impl.key,
      id: "T-0001",
      to: "in-progress",
      note: "taking it",
    });
    expect(moved.card).toMatchObject({ status: "in-progress", by: "implementer" });
    expect(moved.next).toBeNull(); // the starter routes no wake-ups for in-progress
    const refused = await status(client.post("/cards/move", { key: impl.key, id: "T-0001", to: "fixed", note: "x" }));
    expect(refused.status).toBe(403);
    expect(refused.message).toContain("implementer may not move T-0001 from in-progress to fixed");
  });

  test("policy check: heavy commands are wrapped in a lock, live commands blocked, the owner's allowed", async () => {
    const impl = await register("implementer", 1);
    const heavy = await client.post<PolicyCheckResponse>("/policy/check", { key: impl.key, command: "pnpm build" });
    expect(heavy.action).toBe("rewrite");
    if (heavy.action === "rewrite") expect(heavy.command).toMatch(/ lock --specs '.*machine-heavy.*' --label 'implementer#1' -- bash -c 'pnpm build'$/);
    const live = await client.post<PolicyCheckResponse>("/policy/check", { key: impl.key, command: "wrangler deploy" });
    expect(live).toMatchObject({ action: "block" });
    expect(await client.post<PolicyCheckResponse>("/policy/check", { command: "wrangler deploy" })).toEqual({ action: "allow" });
    expect(await client.post<PolicyCheckResponse>("/policy/check", { key: impl.key, command: "git status" })).toEqual({ action: "allow" });
  });

  test("a second hub exits 0 and leaves the first running", async () => {
    const second = Bun.spawn(["bun", MAIN, "--root", root], { stdout: "ignore", stderr: "ignore" });
    expect(await second.exited).toBe(0);
    expect((await client.get<{ version: string }>("/health")).version).toBeTruthy();
  });

  test("SIGTERM removes the socket and the pid file", async () => {
    proc.kill("SIGTERM");
    await proc.exited;
    expect(existsSync(socketPath(root))).toBe(false);
    expect(existsSync(hubFiles(join(root, ".team")).pid)).toBe(false);
  });
});
