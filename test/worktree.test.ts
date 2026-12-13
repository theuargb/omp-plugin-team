import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config/load.ts";
import { findTeamRoot } from "../src/shared/paths.ts";
import { listWorktrees, prepareWorktree, worktreeSlot } from "../src/worktree/worktree.ts";

const temps: string[] = [];
const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "omp-team-wt-")));
  temps.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

function configText(worktrees: Record<string, unknown>): string {
  return JSON.stringify({
    version: 1,
    tracker: { kind: "fs", dir: "reports" },
    roles: { implementer: { tag: "AGENT", emoji: "🔁", maxInstances: 2, worktree: true }, review: { tag: "REVIEW", emoji: "🕵️", worktree: true } },
    prefixes: {},
    statuses: [{ id: "open" }],
    transitions: [],
    create: [],
    nextOwner: [],
    worktrees,
  });
}

/** A git repo on branch `trunk` with a committed team config; worktrees go to `<tmp>/wts`. */
function repo(worktrees: Record<string, unknown> = {}) {
  const base = temp();
  const root = join(base, "main");
  mkdirSync(join(root, ".agents"), { recursive: true });
  const text = configText({ dir: "../wts", ...worktrees });
  writeFileSync(join(root, ".agents", "team.jsonc"), text);
  writeFileSync(join(root, "lock.txt"), "v1\n");
  git(root, "init", "-q", "-b", "trunk");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "init");
  return { base, root, config: parseConfig(text) };
}

describe("team root of linked worktrees", () => {
  test("a linked worktree belongs to its main checkout's team", () => {
    const { base, root } = repo();
    git(root, "worktree", "add", "-q", join(base, "wt"));
    mkdirSync(join(base, "wt", "sub"));
    expect(findTeamRoot(join(base, "wt", "sub"))).toBe(root);
  });

  test("a .git file without commondir (a submodule) stays its own root", () => {
    const dir = temp();
    mkdirSync(join(dir, ".agents"));
    writeFileSync(join(dir, ".agents", "team.jsonc"), "{}");
    mkdirSync(join(dir, "gitdir"));
    writeFileSync(join(dir, ".git"), "gitdir: gitdir\n");
    expect(findTeamRoot(dir)).toBe(dir);
  });
});

describe("worktrees", () => {
  test("ensure creates team/<slot> at the base; setup runs again only when its inputs change", async () => {
    const { base, root, config } = repo({ setup: "echo run >> count", setupWhen: ["lock.txt"] });
    const slot = worktreeSlot(config, root, "implementer", 2)!;
    expect(slot).toMatchObject({ name: "implementer-2", label: "implementer#2", path: join(base, "wts", "implementer-2"), branch: "team/implementer-2" });
    expect(worktreeSlot(config, root, "review", 1)!.name).toBe("review");

    expect((await prepareWorktree(config, root, slot)).ran).toBe(true);
    expect(git(slot.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("team/implementer-2");
    expect(git(slot.path, "rev-parse", "HEAD")).toBe(git(root, "rev-parse", "trunk"));
    expect((await prepareWorktree(config, root, slot)).ran).toBe(false);
    writeFileSync(join(slot.path, "lock.txt"), "v2\n");
    expect((await prepareWorktree(config, root, slot)).ran).toBe(true);
    expect(readFileSync(join(slot.path, "count"), "utf8")).toBe("run\nrun\n");

    const listed = listWorktrees(config, root);
    expect(listed.map((w) => [w.label, w.exists, w.prepared])).toEqual([
      ["implementer#1", false, false],
      ["implementer#2", true, true],
      ["review", false, false],
    ]);
  });

  test("a failing setup throws with its exit code and output tail, and is retried next time", async () => {
    const { root, config } = repo({ setup: "echo broken-dep; exit 3" });
    const slot = worktreeSlot(config, root, "review", 1)!;
    const attempt = () => prepareWorktree(config, root, slot);
    await expect(attempt()).rejects.toThrow(/worktree setup of review failed \(exit 3\); last lines:\nbroken-dep/);
    await expect(attempt()).rejects.toThrow(/exit 3/);
  });
});
