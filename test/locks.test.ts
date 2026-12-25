// `omp-team lock` as a real process: queueing, stale holders, timeouts, re-entrancy, exit codes, and readLocks.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config/load.ts";
import { readLocks } from "../src/locks/locks.ts";
import { fixtureRoot, STARTER } from "./helpers.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function lockProc(dir: string, args: string[], cmd: string[], env: Record<string, string> = {}) {
  const specs = JSON.stringify([{ resource: "r", dir, capacity: 1 }]);
  return Bun.spawn(["bun", CLI, "lock", "--specs", specs, ...args, "--", ...cmd], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
}

/** Polls state written by other processes (lock dirs); fake timers cannot drive a child process. */
async function waitFor(check: () => boolean, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await Bun.sleep(25);
}

describe("omp-team lock", () => {
  test("a second command waits for the holder and names it; readLocks shows holder and waiter", async () => {
    const root = fixtureRoot();
    const config = parseConfig(readFileSync(STARTER, "utf8").replace('"machine-heavy": { "capacity": 1, "scope": "machine"', '"machine-heavy": { "capacity": 1, "scope": "machine" }, "r": { "scope": "root"'));
    const dir = join(root, ".team", "locks");
    const started = Date.now();
    const first = lockProc(dir, ["--root", root, "--label", "a"], ["sleep", "1"]);
    await waitFor(() => readLocks(config, root).find((l) => l.resource === "r")!.holders.length === 1);
    const second = lockProc(dir, ["--root", root, "--label", "b"], ["true"]);
    await waitFor(() => readLocks(config, root).find((l) => l.resource === "r")!.waiting.length === 1);
    const state = readLocks(config, root).find((l) => l.resource === "r")!;
    expect(state.holders.map((h) => h.label)).toEqual(["a"]);
    expect(state.waiting.map((w) => w.label)).toEqual(["b"]);
    expect(await first.exited).toBe(0);
    expect(await second.exited).toBe(0);
    expect(await new Response(second.stderr).text()).toContain("waiting for r, held by: a");
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
    expect(readLocks(config, root).find((l) => l.resource === "r")).toMatchObject({ holders: [], waiting: [] });
  });

  test("another team's holder of a shared lock is named with its project", async () => {
    const root = fixtureRoot();
    const config = parseConfig(readFileSync(STARTER, "utf8").replace('"machine-heavy": { "capacity": 1, "scope": "machine"', '"machine-heavy": { "capacity": 1, "scope": "machine" }, "r": { "scope": "root"'));
    const dir = join(root, ".team", "locks");
    const other = join(mkdtempSync(join(tmpdir(), "omp-team-other-")), "shop");
    const holder = lockProc(dir, ["--root", other, "--label", "deploy"], ["sleep", "2"]);
    await waitFor(() => readLocks(config, root).find((l) => l.resource === "r")!.holders.length === 1);
    const mine = lockProc(dir, ["--root", root, "--label", "qa", "--wait", "5"], ["true"]);
    await waitFor(() => readLocks(config, root).find((l) => l.resource === "r")!.waiting.length === 1);
    const state = readLocks(config, root).find((l) => l.resource === "r")!;
    expect(state.holders.map((h) => h.label)).toEqual(["shop: deploy"]);
    expect(state.waiting.map((w) => w.label)).toEqual(["qa"]);
    expect(await mine.exited).toBe(0);
    expect(await new Response(mine.stderr).text()).toContain("held by: shop: deploy");
    await holder.exited;
  });

  test("a slot held by a dead process is broken", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-team-locks-"));
    const dead = Bun.spawn(["true"]);
    await dead.exited;
    mkdirSync(join(dir, "r.1"));
    writeFileSync(join(dir, "r.1", "holder.json"), JSON.stringify({ label: "ghost", pid: dead.pid, since: "2026-01-01T00:00:00Z", command: "x", root: dir }));
    const started = Date.now();
    const proc = lockProc(dir, ["--wait", "5"], ["true"]);
    expect(await proc.exited).toBe(0);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  test("--wait gives up with exit 75; a held resource in OMP_TEAM_LOCKS is not taken again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-team-locks-"));
    const holder = lockProc(dir, ["--label", "a"], ["sleep", "3"]);
    await waitFor(() => {
      try {
        return readFileSync(join(dir, "r.1", "holder.json"), "utf8").includes('"a"');
      } catch {
        return false;
      }
    });
    const timedOut = lockProc(dir, ["--wait", "1"], ["true"]);
    expect(await timedOut.exited).toBe(75);
    expect(await new Response(timedOut.stderr).text()).toContain("gave up after 1s");
    const started = Date.now();
    const nested = lockProc(dir, ["--wait", "1"], ["true"], { OMP_TEAM_LOCKS: "r" });
    expect(await nested.exited).toBe(0);
    expect(Date.now() - started).toBeLessThan(1000);
    holder.kill();
    await holder.exited;
  });

  test("waiters get the slot in arrival order; a dead or stopped waiter holds no place", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-team-locks-"));
    const log = join(dir, "order");
    const waiters = () => readdirSync(dir).filter((n) => n.startsWith("r.wait.")).length;
    const holder = lockProc(dir, ["--label", "a"], ["sleep", "4"]);
    await waitFor(() => existsSync(join(dir, "r.1", "holder.json")));
    const queued = [];
    for (const [i, name] of ["w1", "w2", "w3", "w4"].entries()) {
      queued.push(lockProc(dir, ["--label", name], ["bash", "-c", `echo ${name} >> ${log}; sleep 0.4`]));
      await waitFor(() => waiters() === i + 1);
    }
    // The first in line dies without cleaning up; a file of a live process that no longer polls is left behind too.
    queued[0]!.kill("SIGKILL");
    await queued[0]!.exited;
    const left = join(dir, "r.wait.1.1.json");
    writeFileSync(left, JSON.stringify({ label: "ghost", pid: process.pid, since: "2026-01-01T00:00:00Z", command: "x", root: dir, arrived: 1 }));
    utimesSync(left, new Date(0), new Date(0));
    await holder.exited;
    await Promise.all(queued.slice(1).map((p) => p.exited));
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["w2", "w3", "w4"]);
  }, 15_000);

  test("the command's exit code passes through", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-team-locks-"));
    expect(await lockProc(dir, [], ["bash", "-c", "exit 7"]).exited).toBe(7);
  });
});
