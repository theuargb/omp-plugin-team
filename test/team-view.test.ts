// The board payload behind the Team and Town pages, from a real hub: agent focus, the message lane, active columns
// and recent moves.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HubClient } from "../src/client/hub-client.ts";
import type { BoardData } from "../src/hub/hub.ts";
import { hubFiles } from "../src/shared/paths.ts";
import type { PollResponse, RegisterResponse } from "../src/shared/protocol.ts";
import { card, fixtureRoot } from "./helpers.ts";

const MAIN = join(import.meta.dir, "..", "src", "hub", "main.ts");
let root: string;
let base: string;
let client: HubClient;
let proc: ReturnType<typeof Bun.spawn>;

const board = async () => (await (await fetch(`${base}api/board`)).json()) as BoardData;
const register = (role: string) => client.post<RegisterResponse>("/sessions/register", { sessionId: `${role}-1`, pid: process.pid, role });
const move = (key: string, to: string) => client.post("/cards/move", { key, id: "T-0001", to, note: `to ${to}` });

beforeAll(async () => {
  root = fixtureRoot([card("T-0001", "open"), card("R-0001", "handed-off", { by: "implementer" })]);
  client = new HubClient(root);
  proc = Bun.spawn(["bun", MAIN, "--root", root], { stdout: "ignore", stderr: "inherit" });
  const urlFile = hubFiles(join(root, ".team")).board;
  // The hub is another process: wait for it to publish its board URL (fake timers cannot drive it).
  for (let i = 0; i < 100 && !existsSync(urlFile); i++) await Bun.sleep(100);
  base = readFileSync(urlFile, "utf8").trim();
});

afterAll(() => {
  proc.kill();
});

describe("team board payload", () => {
  test("an agent is on the card it took, and off it once the card waits on someone else", async () => {
    const impl = await register("implementer");
    await move(impl.key, "in-progress");
    const slot = (b: BoardData) => b.crew.find((c) => c.label === "implementer#1");
    expect(slot(await board())?.focus).toBe("T-0001");
    await move(impl.key, "handed-off");
    const after = await board();
    expect(slot(after)?.focus).toBeUndefined();
    expect(after.moves[0]).toMatchObject({ op: "move", id: "T-0001", from: "in-progress", to: "handed-off", actor: "implementer#1" });
  });

  test("a sent message shows pending with its sender, then taken by the session that acked it", async () => {
    const impl = await register("implementer");
    await client.post("/send", { key: impl.key, to: "review", verb: "REVIEW", text: "x" });
    const sent = (await board()).messages.find((m) => m.kind === "message");
    expect(sent).toMatchObject({ from: "implementer#1", to: "review", text: "REVIEW x" });
    expect(sent?.takenBy).toBeUndefined();

    const review = await register("review");
    const polled = await client.get<PollResponse>(`/sessions/${review.key}/poll?timeout=2000`);
    await client.post(`/sessions/${review.key}/ack`, { ids: polled.deliveries.map((d) => d.id) });
    const after = await board();
    expect(after.messages.find((m) => m.id === sent!.id)).toMatchObject({ takenBy: "review", takenAt: expect.any(String) });
    // The card router's wake-up for the handed-off card is in the lane too, sent by "cards".
    expect(after.messages.some((m) => m.from === "cards" && m.to === "review" && m.kind === "wake")).toBe(true);
  });

  test("columns whose statuses route to a role are active", async () => {
    const active = Object.fromEntries((await board()).columns.map((c) => [c.id, c.active]));
    expect(active).toMatchObject({ review: true, work: true, released: false, paused: false, closed: false });
  });
});
