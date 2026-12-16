// A real hub with a fake omp (OMP_TEAM_OMP) and tmux (PATH): role session resume, roster adoption, scheduled runs, notifications.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HubClient, HubError } from "../src/client/hub-client.ts";
import { hubFiles, socketPath } from "../src/shared/paths.ts";
import type { Delivery, LaunchPlan, PollResponse, RegisterResponse, RosterView, WhoResponse } from "../src/shared/protocol.ts";
import { card, fixtureRoot } from "./helpers.ts";

const MAIN = join(import.meta.dir, "..", "src", "hub", "main.ts");
const U = "0193a000-0000-7000-8000-000000000001";
const FAKE_OMP = `#!/usr/bin/env bash
root="$(dirname "$0")"
if [ "$1" = config ] && [ "$3" = modelRoles ]; then
  echo '{"key":"modelRoles","value":{"slow":"p/m1:high","image":"p/i","review":"p/m2"}}'
  exit 0
fi
if [ "$1" = session ] && [ "$2" = lease ]; then
  ids=$(sed 's/.*/"&"/' "$root/held.txt" 2>/dev/null | paste -sd, -)
  echo "{\\"held\\":[$ids],\\"unknown\\":[]}"
  exit 0
fi
exit 0
`;
/** Records its arguments; no tmux session exists yet. */
const FAKE_TMUX = `#!/usr/bin/env bash
echo "$*" >> "$(dirname "$(dirname "$0")")/tmux.txt"
[ "$1" = has-session ] && exit 1
exit 0
`;

let root: string;
let client: HubClient;
let proc: ReturnType<typeof Bun.spawn>;

interface Run {
  outcome: string;
  detail: string;
  by?: { label: string };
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

const nightly = async () => {
  const { schedules } = await client.get<{ schedules: { id: string; current?: Run; last?: Run }[] }>("/schedules");
  return schedules.find((x) => x.id === "nightly")!;
};

const notices = () => (existsSync(join(root, "notices.txt")) ? readFileSync(join(root, "notices.txt"), "utf8") : "");

beforeAll(async () => {
  root = fixtureRoot([card("T-0001", "open")]);
  const file = join(root, ".agents", "team.jsonc");
  const notify = JSON.stringify({ desktop: false, command: `printf '%s|%s\\n' "$OMP_TEAM_NOTICE_KIND" "$OMP_TEAM_NOTICE_TEXT" >> notices.txt` });
  writeFileSync(
    file,
    readFileSync(file, "utf8")
      .replace('"notify": { "desktop": false }', `"notify": ${notify}`)
      .replace('"tag": "QA",', '"tag": "QA", "model": "@slow",')
      .replace(
        '"schedules": {',
        '"schedules": { "nightly": { "role": "qa", "cron": "0 1 * * *", "prompt": "go" }, "nightly-skip": { "role": "deploy", "cron": "0 2 * * *", "prompt": "go", "whenStopped": "skip" },',
      ),
  );
  const omp = join(root, "fake-omp");
  writeFileSync(omp, FAKE_OMP);
  chmodSync(omp, 0o755);
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "tmux"), FAKE_TMUX);
  chmodSync(join(root, "bin", "tmux"), 0o755);
  client = new HubClient(root);
  proc = Bun.spawn(["bun", MAIN, "--root", root], {
    stdout: "ignore",
    stderr: "inherit",
    env: { ...process.env, OMP_TEAM_OMP: omp, PATH: `${join(root, "bin")}:${process.env.PATH}` },
  });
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

  test("a schedule with the role stopped starts its session, which takes the envelope and finishes the run", async () => {
    const { run } = await client.post<{ run: Run }>("/schedules/nightly/run", {});
    expect(run.outcome).toBe("queued");
    expect(run.detail).toStartWith("queued for qa; started qa (resumed session");
    const tmux = readFileSync(join(root, "tmux.txt"), "utf8");
    expect(tmux).toContain("new-session");
    expect(tmux).toContain("OMP_TEAM_ROLE=qa");
    expect(tmux).toContain(`--session-id ${U} --model @slow`);

    const qa = await client.post<RegisterResponse>("/sessions/register", { sessionId: U, pid: process.pid, role: "qa" });
    const polled = await client.get<PollResponse>(`/sessions/${qa.key}/poll?timeout=2000`);
    const envelope = polled.deliveries.find((d) => d.content.startsWith("[schedule nightly] go"));
    expect(envelope?.kind).toBe("wake");
    await client.post(`/sessions/${qa.key}/ack`, { ids: polled.deliveries.map((d) => d.id) });
    expect((await nightly()).current).toMatchObject({ outcome: "taken", detail: "taken by qa", by: { label: "qa" } });
    await client.post(`/sessions/${qa.key}/state`, { busy: true });
    await client.post(`/sessions/${qa.key}/state`, { busy: false });
    const done = await nightly();
    expect(done.current).toBeUndefined();
    expect(done.last).toMatchObject({ outcome: "done", detail: "qa finished its turn" });
    await client.post(`/sessions/${qa.key}/unregister`, {});
  });

  test("whenStopped skip records a skipped run when the role is stopped", async () => {
    const { run } = await client.post<{ run: Run }>("/schedules/nightly-skip/run", {});
    expect(run).toMatchObject({ outcome: "skipped", detail: "deploy not running (whenStopped: skip)" });
  });

  test("a schedule with a live session is queued to it as a wake-up", async () => {
    const qa = await client.post<RegisterResponse>("/sessions/register", { sessionId: U, pid: process.pid, role: "qa" });
    const { run } = await client.post<{ run: Run }>("/schedules/nightly/run", {});
    expect(run).toMatchObject({ outcome: "queued", detail: "queued for qa (live: qa)" });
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

    // omp's chat roles: built-ins in omp's order, then custom ones; model-kind roles (image) are not offered.
    const roles = (await board("GET", "model-roles")).json.roles as { role: string; assigned?: string }[];
    expect(roles.slice(0, 3)).toEqual([{ role: "default" }, { role: "smol" }, { role: "slow", assigned: "p/m1:high" }]);
    expect(roles.at(-1)).toEqual({ role: "review", assigned: "p/m2" });
    expect(roles.some((r) => r.role === "image")).toBe(false);
    expect((await board("POST", "roles/insights/model", { model: "@slow", effort: null })).json).toMatchObject({ model: "@slow", effort: null });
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
