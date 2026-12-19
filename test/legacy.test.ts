// Leftovers of per-project hubs: unit roots and pid-file hubs the machine hub retires.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { legacyUnitRoot, retireLegacyHub } from "../src/hub/legacy.ts";
import { fixtureRoot } from "./helpers.ts";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a legacy unit's root is its WorkingDirectory, % unescaped", () => {
  expect(legacyUnitRoot("[Service]\nWorkingDirectory=/a/100%%\nExecStart=x\n")).toBe("/a/100%");
});

test("a running legacy hub is stopped and its files removed", async () => {
  const root = fixtureRoot();
  const fake = join(mkdtempSync(join(tmpdir(), "omp-team-legacy-")), "hub", "main.ts");
  mkdirSync(join(fake, ".."), { recursive: true });
  writeFileSync(fake, "await Bun.sleep(60_000);\n");
  const child = Bun.spawn(["bun", fake], { stdout: "ignore", stderr: "ignore" });
  mkdirSync(join(root, ".team"), { recursive: true });
  writeFileSync(join(root, ".team", "hub.pid"), `${child.pid}\n`);
  writeFileSync(join(root, ".team", "board.url"), "http://127.0.0.1:1/\n");
  try {
    await retireLegacyHub(root);
    await child.exited;
    expect(existsSync(join(root, ".team", "hub.pid"))).toBe(false);
    expect(existsSync(join(root, ".team", "board.url"))).toBe(false);
  } finally {
    child.kill();
  }
});

test("a stale pid naming another program is left alone", async () => {
  const root = fixtureRoot();
  const other = Bun.spawn(["sleep", "30"]);
  mkdirSync(join(root, ".team"), { recursive: true });
  writeFileSync(join(root, ".team", "hub.pid"), `${other.pid}\n`);
  try {
    await retireLegacyHub(root);
    expect(alive(other.pid)).toBe(true);
    expect(existsSync(join(root, ".team", "hub.pid"))).toBe(false);
  } finally {
    other.kill();
  }
});
