// Owner session control (stop / interrupt / restart through the long poll, SIGTERM fallback) and the omp usage view,
// on an in-process hub with a fake omp (OMP_TEAM_OMP) and tmux (PATH).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpError } from "../src/hub/errors.ts";
import { Hub } from "../src/hub/hub.ts";
import { UsageCache } from "../src/hub/omp.ts";
import { fixtureRoot } from "./helpers.ts";

const PID = 4242;
const SESSION = "0193a000-0000-7000-8000-0000000000aa";
const USAGE = {
  generatedAt: 1797348958841,
  reports: [
    {
      provider: "anthropic",
      limits: [
        { label: "Claude 5 Hour", status: "ok", window: { label: "5 Hour" }, amount: { used: 30, limit: 100, usedFraction: 0.3 } },
        { label: "Claude 7 Day", status: "exhausted", window: { label: "7 Day", resetsAt: 1797944512000 }, amount: { used: 100, limit: 100 } },
      ],
      metadata: { email: "a@example.com", accountId: "x", credentialId: 3 },
    },
  ],
  accountsWithoutUsage: [{ provider: "openai", type: "oauth" }],
  capacity: { anthropic: [{ remainingAccounts: 0 }] },
};

let bin: string;
let log: string;
const saved = { omp: process.env.OMP_TEAM_OMP, path: process.env.PATH };

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), "omp-team-control-"));
  bin = join(dir, "bin");
  log = join(dir, "calls.txt");
  mkdirSync(bin);
  writeFileSync(join(dir, "usage.json"), JSON.stringify(USAGE));
  const omp = join(dir, "fake-omp");
  writeFileSync(
    omp,
    `#!/usr/bin/env bash
echo "omp $*" >> "${log}"
if [ "$1" = usage ] && [ "$2" = --json ]; then cat "${join(dir, "usage.json")}"; exit 0; fi
if [ "$1" = session ] && [ "$2" = lease ]; then echo '{"held":[],"unknown":[]}'; exit 0; fi
exit 0
`,
  );
  writeFileSync(join(bin, "tmux"), `#!/usr/bin/env bash\necho "tmux $*" >> "${log}"\n[ "$1" = has-session ] && exit 1\nexit 0\n`);
  chmodSync(omp, 0o755);
  chmodSync(join(bin, "tmux"), 0o755);
  process.env.OMP_TEAM_OMP = omp;
  process.env.PATH = `${bin}:${saved.path}`;
});

afterAll(() => {
  if (saved.omp === undefined) delete process.env.OMP_TEAM_OMP;
  else process.env.OMP_TEAM_OMP = saved.omp;
  process.env.PATH = saved.path;
});

const calls = () => (existsSync(log) ? readFileSync(log, "utf8") : "");

/** A hub whose fake process table holds PID until `kill` (recorded) ends it. */
function setup() {
  const alive = new Set([PID]);
  const killed: number[] = [];
  const hub = new Hub(fixtureRoot(), {
    persist: false,
    isAlive: (pid) => alive.has(pid),
    kill: (pid) => {
      killed.push(pid);
      alive.delete(pid);
    },
    stopGraceMs: 50,
  });
  const { key } = hub.register({ sessionId: SESSION, pid: PID, role: "qa" });
  return { hub, key, alive, killed };
}

function status(fn: () => unknown): number {
  try {
    fn();
    return 200;
  } catch (error) {
    if (error instanceof HttpError) return error.status;
    throw error;
  }
}

describe("session control", () => {
  test("interrupt needs a busy session and reaches it once through the poll", async () => {
    const { hub, key } = setup();
    expect(status(() => hub.controlSession("qa", 1, "interrupt"))).toBe(409);
    hub.setBusy(key, true);
    expect(hub.controlSession("qa", 1, "interrupt").detail).toBe("interrupting qa's turn");
    const first = await hub.poll(key, 1000);
    expect(first.control).toBe("interrupt");
    expect(first.deliveries).toEqual([]);
    expect((await hub.poll(key, 10)).control).toBeUndefined();
  });

  test("stop ends a waiting poll at once; a session that unregisters is not killed", async () => {
    const { hub, key, killed } = setup();
    const waiting = hub.poll(key, 5000);
    const started = Date.now();
    hub.controlSession("qa", 1, "stop");
    expect((await waiting).control).toBe("stop");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(hub.controlSession("qa", 1, "stop").detail).toBe("qa is already stopping");
    hub.unregister(key);
    await Bun.sleep(100);
    expect(killed).toEqual([]);
  });

  test("stop falls back to SIGTERM when the session does not leave", async () => {
    const { hub, killed } = setup();
    hub.controlSession("qa", 1, "stop");
    await Bun.sleep(100);
    expect(killed).toEqual([PID]);
  });

  test("a slot with no session is not running", () => {
    const { hub } = setup();
    expect(status(() => hub.controlSession("qa", 2, "stop"))).toBe(409);
    expect(status(() => hub.controlSession("nobody", 1, "stop"))).toBe(404);
  });

  test("restart waits for the omp to exit and resumes the same session in tmux", async () => {
    const { hub } = setup();
    const out = await hub.restartSession("qa", 1);
    expect(out.detail).toStartWith("restarted qa: started qa (resumed session");
    expect(calls()).toContain(`--session-id ${SESSION}`);
    expect(hub.sessions.instance("qa", 1)).toBeUndefined();
  });
});

describe("start all / stop all", () => {
  test("start all launches every slot that is not running; stop all stops each live session once", async () => {
    const { hub, key } = setup();
    const before = calls().length;
    const out = await hub.startAll();
    expect(out.detail).toMatch(/^started \d+ of \d+ sessions in tmux session /);
    const launched = calls().slice(before);
    expect(launched).toContain("OMP_TEAM_ROLE=director");
    expect(launched).not.toContain("OMP_TEAM_ROLE=qa ");
    expect(hub.stopAll().detail).toBe("stopping 1 session");
    expect((await hub.poll(key, 10)).control).toBe("stop");
    expect(hub.stopAll().detail).toBe("no session to stop");
  });
});

describe("usage", () => {
  test("maps omp usage --json, caches it, and invalidates on refresh", async () => {
    const usage = new UsageCache(fixtureRoot());
    const before = calls().split("omp usage --json").length;
    const view = await usage.get(false);
    expect(view.accounts).toEqual([
      {
        provider: "anthropic",
        account: "a@example.com",
        plan: undefined,
        limits: [
          { label: "5 Hour", usedFraction: 0.3, status: "ok", resetsAt: undefined },
          { label: "7 Day", usedFraction: 1, status: "exhausted", resetsAt: new Date(1797944512000).toISOString() },
        ],
      },
    ]);
    expect(view.withoutUsage).toEqual([{ provider: "openai", account: "oauth" }]);
    expect(view.exhaustedProviders).toEqual(["anthropic"]);
    await usage.get(false);
    expect(calls().split("omp usage --json").length - before).toBe(1);
    await usage.get(true);
    expect(calls()).toContain("omp usage invalidate");
    expect(calls().split("omp usage --json").length - before).toBe(2);
  });
});
