// A session start that waits for its worktree setup: one start per slot however long it takes, and the board says what
// it waits for. In-process hub on a git repo, with a fake omp and tmux.
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.ts";
import { acquire, specsFor } from "../src/locks/locks.ts";
import { worktreeRepo } from "./helpers.ts";

const env = { PATH: process.env.PATH, OMP_TEAM_OMP: process.env.OMP_TEAM_OMP };
const temps: string[] = [];
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "omp-team-start-")));
  temps.push(dir);
  return dir;
};
let bin: string;

beforeAll(() => {
  bin = temp();
  writeFileSync(join(bin, "tmux"), `#!/usr/bin/env bash\necho "$*" >> "$(dirname "$0")/tmux.txt"\n`);
  // `omp session lease`: held.txt lists the open sessions.
  writeFileSync(join(bin, "omp"), `#!/usr/bin/env bash\necho "{\\"held\\":[$(cat "$(dirname "$0")/held.txt" 2>/dev/null)]}"\n`);
  for (const name of ["tmux", "omp"]) chmodSync(join(bin, name), 0o755);
  process.env.PATH = `${bin}:${env.PATH}`;
  process.env.OMP_TEAM_OMP = join(bin, "omp");
});
afterEach(() => {
  setSystemTime();
  for (const name of ["tmux.txt", "held.txt"]) rmSync(join(bin, name), { force: true });
});
afterAll(() => {
  process.env.PATH = env.PATH;
  if (env.OMP_TEAM_OMP === undefined) delete process.env.OMP_TEAM_OMP;
  else process.env.OMP_TEAM_OMP = env.OMP_TEAM_OMP;
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const windows = () =>
  existsSync(join(bin, "tmux.txt")) ? readFileSync(join(bin, "tmux.txt"), "utf8").split("\n").filter((l) => l.startsWith("new-window")) : [];
const ahead = (ms: number) => setSystemTime(new Date(Date.now() + ms));

/** A hub whose first worktree setups queue for `heavy`, which the test holds until `release`. */
async function queuedHub() {
  const { root, config } = worktreeRepo(temp(), { setup: "true", setupLock: "heavy" }, { heavy: { scope: "root" } });
  const release = await acquire(specsFor(config, root, ["heavy"]), { label: "other", command: "x", root }, { waitMs: 0, onWait() {}, held: new Set() });
  const hub = new Hub(root, { persist: false });
  const starting = async (instance: number) => (await hub.board()).crew.find((s) => s.role === "implementer" && s.instance === instance)!.starting?.detail;
  /** The setup reaches the lock after git calls and polls: real time, so poll for it. */
  const waiting = async (instance: number) => {
    for (let i = 0; i < 100 && !(await starting(instance))?.startsWith("waiting for"); i++) await Bun.sleep(20);
    expect(await starting(instance)).toBe("waiting for heavy, held by other");
  };
  return { hub, release, starting, waiting };
}

describe("a start queued for its worktree setup", () => {
  test("keeps its slot however long it waits, opens one omp, and frees the slot when that omp never registers", async () => {
    const { hub, release, starting, waiting } = await queuedHub();
    const first = hub.startSession("implementer", { instance: 1 });
    await waiting(1);

    ahead(121_000);
    await hub.tick();
    for (let click = 0; click < 3; click++) {
      await expect(hub.startSession("implementer", { instance: 1 })).rejects.toThrow(/implementer#1 is starting \(waiting for heavy, held by other\)/);
    }

    release();
    await first;
    expect(windows()).toHaveLength(1);
    expect(await starting(1)).toBe("opening omp");

    ahead(121_000);
    await hub.tick();
    expect(await starting(1)).toBeUndefined();
  });

  test("opens nothing when a session took the slot meanwhile", async () => {
    const { hub, release, starting, waiting } = await queuedHub();
    const start = hub.startSession("implementer", { instance: 2 });
    await waiting(2);
    hub.register({ sessionId: "from-a-terminal", pid: process.pid, role: "implementer", preferredInstance: 2 });
    release();
    await expect(start).rejects.toThrow(/implementer#2 is already running/);
    expect(windows()).toEqual([]);
    expect(await starting(2)).toBeUndefined();
  });

  test("opens nothing when another omp opened the session meanwhile", async () => {
    const { hub, release, waiting } = await queuedHub();
    const id = "0193a000-0000-7000-8000-000000000001";
    hub.adoptSession("implementer#1", id);
    const start = hub.startSession("implementer", { instance: 1 });
    await waiting(1);
    writeFileSync(join(bin, "held.txt"), `"${id}"`);
    release();
    await expect(start).rejects.toThrow(/is open in another omp process/);
    expect(windows()).toEqual([]);
  });
});
