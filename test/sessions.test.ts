// A real hub with a fake omp (OMP_TEAM_OMP): role session resume, roster adoption, scheduled runs, notifications.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HubClient, HubError } from "../src/client/hub-client.ts";
import { hubFiles, socketPath } from "../src/shared/paths.ts";
import type { Delivery, LaunchPlan, PollResponse, RegisterResponse, RosterView, WhoResponse } from "../src/shared/protocol.ts";
import { card, fixtureRoot } from "./helpers.ts";

const MAIN = join(import.meta.dir, "..", "src", "hub", "main.ts");
const U = "0193a000-0000-7000-8000-000000000001";
const FAKE_OMP = `#!/usr/bin/env bash
root="$(dirname "$0")"
if [ "$1" = models ]; then
  echo '{"models":[{"provider":"p","kind":"chat","id":"m1","selector":"p/m1","name":"M1","reasoning":true,"thinking":["low","high"]},{"provider":"p","kind":"image","id":"i","selector":"p/i","name":"I","reasoning":false,"thinking":null}]}'
  exit 0
fi
if [ "$1" = session ] && [ "$2" = lease ]; then
  ids=$(sed 's/.*/"&"/' "$root/held.txt" 2>/dev/null | paste -sd, -)
  echo "{\\"held\\":[$ids],\\"unknown\\":[]}"
  exit 0
fi
echo "ARGS: $*"
echo "ROLE:$OMP_TEAM_ROLE"
exit "$(cat "$root/exit.txt" 2>/dev/null || echo 0)"
`;

let root: string;
let client: HubClient;
let proc: ReturnType<typeof Bun.spawn>;

interface Run {
  outcome: string;
  detail: string;
  exitCode?: number;
  log?: string;
}

async function status(promise: Promise<unknown>): Promise<{ status: number; message: string }> {
  try {
    await promise;
    return { status: 200, message: "" };
  } catch (error) {
    if (error instanceof HubError) return { status: error.status, message: error.message };
    throw error;
  }
}

/** Polls the hub process (runs end in another process); fake timers cannot drive it. */
async function until<T>(read: () => Promise<T | undefined>, ms = 3000): Promise<T | undefined> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined || Date.now() > deadline) return value;
    await Bun.sleep(50);
  }
}

const lastRun = () =>
  until(async () => {
    const { schedules } = await client.get<{ schedules: { id: string; running?: unknown; last?: Run }[] }>("/schedules");
    const s = schedules.find((x) => x.id === "nightly")!;
    return s.running || s.last?.outcome === "started" ? undefined : s.last;
  });

const notices = () => (existsSync(join(root, "notices.txt")) ? readFileSync(join(root, "notices.txt"), "utf8") : "");

beforeAll(async () => {
  root = fixtureRoot([card("T-0001", "open")]);
  const file = join(root, ".agents", "team.jsonc");
  const notify = JSON.stringify({ desktop: false, command: `printf '%s|%s\\n' "$OMP_TEAM_NOTICE_KIND" "$OMP_TEAM_NOTICE_TEXT" >> notices.txt` });
  writeFileSync(
    file,
    readFileSync(file, "utf8")
      .replace('"notify": { "desktop": false }', `"notify": ${notify}`)
      .replace('"schedules": {', '"schedules": { "nightly": { "role": "qa", "cron": "0 1 * * *", "prompt": "go", "maxTime": "5m" },'),
  );
  const omp = join(root, "fake-omp");
  writeFileSync(omp, FAKE_OMP);
  chmodSync(omp, 0o755);
  client = new HubClient(root);
  proc = Bun.spawn(["bun", MAIN, "--root", root], { stdout: "ignore", stderr: "inherit", env: { ...process.env, OMP_TEAM_OMP: omp } });
  await until(async () => (existsSync(socketPath(root)) ? true : undefined));
  await client.get("/health");
});

afterAll(() => {
  proc.kill();
});

describe("role sessions, schedules, notifications", () => {
  test("a role resumes its last session unless it is open elsewhere or --new", async () => {
    const qa = await client.post<RegisterResponse>("/sessions/register", { sessionId: U, pid: process.pid, role: "qa" });
    await client.post(`/sessions/${qa.key}/unregister`, {});
    expect(await client.post<LaunchPlan>("/launch", { role: "qa" })).toEqual({ role: "qa", instance: 1, label: "qa", sessionId: U, resumed: true, cwd: root });
    const fresh = await client.post<LaunchPlan>("/launch", { role: "qa", fresh: true });
    expect(fresh.resumed).toBe(false);
    expect(fresh.sessionId).not.toBe(U);
    writeFileSync(join(root, "held.txt"), `${U}\n`);
    const held = await status(client.post("/launch", { role: "qa" }));
    expect(held.status).toBe(409);
    expect(held.message).toContain("open in another omp process");
    rmSync(join(root, "held.txt"));
  });

  test("adopting a session checks the id and shows in the roster", async () => {
    expect((await status(client.post("/roster/adopt", { role: "upstream", sessionId: "bad" }))).status).toBe(400);
    const id = "0193a000-0000-7000-8000-000000000002";
    await client.post("/roster/adopt", { role: "upstream", sessionId: id });
    const { roster } = await client.get<{ roster: RosterView[] }>("/roster");
    expect(roster.find((e) => e.role === "upstream")).toMatchObject({ sessionId: id, label: "upstream", live: null });
  });

  test("a schedule with no live session runs headless in the role's session", async () => {
    const { run } = await client.post<{ run: Run }>("/schedules/nightly/run", {});
    expect(run.outcome).toBe("started");
    const last = await lastRun();
    expect(last).toMatchObject({ outcome: "ok", exitCode: 0 });
    const log = readFileSync(last!.log!, "utf8");
    expect(log).toContain(`--session-id ${U}`);
    expect(log).toContain("--max-time 5m");
    expect(log).toContain("[schedule nightly] go");
    expect(log).toContain("ROLE:qa");
  });

  test("a failed run is reported and notified", async () => {
    writeFileSync(join(root, "exit.txt"), "3");
    await client.post("/schedules/nightly/run", {});
    expect(await lastRun()).toMatchObject({ outcome: "failed", exitCode: 3 });
    rmSync(join(root, "exit.txt"));
    expect(await until(async () => (/^schedule\|.*run failed \(exit 3\)/m.test(notices()) ? true : undefined))).toBe(true);
  });

  test("a schedule with a live session is delivered to it as a wake-up", async () => {
    const qa = await client.post<RegisterResponse>("/sessions/register", { sessionId: U, pid: process.pid, role: "qa" });
    const { run } = await client.post<{ run: Run }>("/schedules/nightly/run", {});
    expect(run).toMatchObject({ outcome: "delivered", detail: "delivered to qa" });
    const polled = await client.get<{ deliveries: Delivery[] }>(`/sessions/${qa.key}/poll?timeout=2000`);
    expect(polled.deliveries).toContainEqual(expect.objectContaining({ kind: "wake", content: expect.stringContaining("[schedule nightly] go") }));
  });

  test("role model: the board sets it, team.jsonc keeps its comments, a live poll returns it", async () => {
    const base = readFileSync(hubFiles(join(root, ".team")).board, "utf8").trim().replace(/\/?$/, "/");
    const board = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${base}api/${path}`, {
        method,
        headers: { origin: base.replace(/\/$/, ""), ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };
    const file = join(root, ".agents", "team.jsonc");
    const original = readFileSync(file, "utf8");
    const qa = await client.post<RegisterResponse>("/sessions/register", { sessionId: "0193a000-0000-7000-8000-000000000003", pid: process.pid, role: "insights" });
    expect(qa.model).toEqual({ model: null, effort: null });
    const started = Date.now();
    const pending = client.get<PollResponse>(`/sessions/${qa.key}/poll?timeout=10000&model=${encodeURIComponent("|")}`);
    await Bun.sleep(200);
    expect((await board("POST", "roles/insights/model", { model: "p/m1", effort: "high" })).status).toBe(200);
    const polled = await pending;
    expect(Date.now() - started).toBeLessThan(3000);
    expect(polled.model).toEqual({ model: "p/m1", effort: "high" });
    // Only the role's own line changes, and it stays one line.
    const changed = readFileSync(file, "utf8").split("\n").filter((l, i) => l !== original.split("\n")[i]);
    expect(changed).toEqual([expect.stringMatching(/^ {4}"insights": \{ .*"description": "[^"]*", "model": "p\/m1", "effort": "high" \},$/)]);

    const models = await board("GET", "models");
    expect(models.json.models).toEqual([{ selector: "p/m1", name: "M1", provider: "p", efforts: ["off", "low", "high"] }]);
    expect((await board("POST", "roles/insights/model", { model: "bad" })).status).toBe(400);
    expect((await board("POST", "roles/insights/model", { model: null, effort: null })).status).toBe(200);
    expect(readFileSync(file, "utf8")).toBe(original);
    await client.post(`/sessions/${qa.key}/unregister`, {});
  });

  test("a session's model report shows in who and leaves busy alone", async () => {
    const qa = await client.post<RegisterResponse>("/sessions/register", { sessionId: "0193a000-0000-7000-8000-000000000004", pid: process.pid, role: "deploy" });
    await client.post(`/sessions/${qa.key}/state`, { busy: true });
    await client.post(`/sessions/${qa.key}/state`, { model: "p/m1", effort: "high" });
    const who = await client.get<WhoResponse>("/who");
    expect(who.sessions.find((s) => s.role === "deploy")).toMatchObject({ busy: true, model: "p/m1", effort: "high" });
    await client.post(`/sessions/${qa.key}/unregister`, {});
  });

  test("a comment to the owner notifies", async () => {
    const impl = await client.post<RegisterResponse>("/sessions/register", { sessionId: "impl-1", pid: process.pid, role: "implementer" });
    await client.post("/cards/comment", { key: impl.key, id: "T-0001", text: "need your call\non this", to: ["owner"] });
    expect(await until(async () => (/^owner-ping\|card T-0001: need your call on this$/m.test(notices()) ? true : undefined))).toBe(true);
  });
});
