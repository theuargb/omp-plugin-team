// The machine hub process: several projects on one socket and one board, kept apart, registered and forgotten.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { HubClient, HubError } from "../src/client/hub-client.ts";
import type { BoardData } from "../src/hub/hub.ts";
import { homeFiles, socketPath } from "../src/shared/paths.ts";
import type { ProjectView, RegisterResponse, WhoResponse } from "../src/shared/protocol.ts";
import { fixtureRoot, HUB_MAIN, spawnHub } from "./helpers.ts";

let rootA: string;
let rootB: string;
let board: string;
let proc: ReturnType<typeof Bun.spawn>;

const projects = async () => ((await (await fetch(`${board}api/projects`)).json()) as { projects: ProjectView[] }).projects;
async function status(promise: Promise<unknown>): Promise<number> {
  try {
    await promise;
    return 200;
  } catch (error) {
    if (error instanceof HubError) return error.status;
    throw error;
  }
}

beforeAll(async () => {
  rootA = fixtureRoot([], "proj");
  rootB = fixtureRoot([], "proj");
  ({ proc, board } = await spawnHub(rootA));
  await new HubClient(rootB).get("/health");
});

afterAll(() => {
  proc.kill();
});

describe("machine hub", () => {
  test("two roots with the same name get distinct ids and colours", async () => {
    const list = await projects();
    expect(list.map((p) => [p.id, p.root])).toEqual([
      ["proj", rootA],
      ["proj-2", rootB],
    ]);
    expect(list[0]!.color).not.toBe(list[1]!.color);
  });

  test("sessions and board data stay per project", async () => {
    await new HubClient(rootA).post<RegisterResponse>("/sessions/register", { sessionId: "impl-a", pid: process.pid, role: "implementer" });
    expect((await new HubClient(rootB).get<WhoResponse>("/who")).sessions).toEqual([]);
    const data: BoardData = await (await fetch(`${board}api/p/proj/board`)).json();
    expect(data.root).toBe(rootA);
    expect((await fetch(`${board}api/p/nope/board`)).status).toBe(404);
    expect((await projects()).find((p) => p.id === "proj")?.sessions).toBe(1);
  });

  test("a socket request naming no project is refused", async () => {
    const res = await fetch("http://hub/who", { unix: socketPath() });
    expect(res.status).toBe(400);
  });

  test("forget refuses a project with live sessions, then drops it", async () => {
    const machine = new HubClient();
    expect(await status(machine.post("/hub/forget", { project: "proj" }))).toBe(409);
    const a = new HubClient(rootA);
    const { key } = await a.post<RegisterResponse>("/sessions/register", { sessionId: "impl-a", pid: process.pid, role: "implementer" });
    await a.post(`/sessions/${key}/unregister`, {});
    expect(await status(machine.post("/hub/forget", { project: "proj" }))).toBe(200);
    expect((await projects()).map((p) => p.id)).toEqual(["proj-2"]);
  });

  test("a restarted hub serves the registered projects before any client names them", async () => {
    proc.kill("SIGTERM");
    await proc.exited;
    // Explicit env: Bun.spawn's default env does not see OMP_TEAM_HOME set at runtime (it would reach the real hub).
    proc = Bun.spawn(["bun", HUB_MAIN], { stdout: "ignore", stderr: "inherit", env: { ...process.env } });
    // Another process: wait for it to publish its board URL.
    for (let i = 0; i < 100 && !existsSync(homeFiles().board); i++) await Bun.sleep(100);
    board = readFileSync(homeFiles().board, "utf8").trim();
    expect((await projects()).map((p) => [p.id, p.root])).toEqual([["proj-2", rootB]]);
  });
});
