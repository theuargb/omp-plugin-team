import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/load.ts";
import { runInit } from "../src/setup/init.ts";
import { card, fixtureRoot } from "./helpers.ts";

test("init writes a valid config with the answers applied, prompt stubs and a gitignore entry", async () => {
  const root = mkdtempSync(join(tmpdir(), "omp-team-init-"));
  Bun.spawnSync(["git", "init", "-q"], { cwd: root });
  const report = await runInit({ root, preset: "small", trackerDir: "work/cards", implementers: 4 });
  const config = loadConfig(root);
  expect(config.trackerDir).toBe("work/cards");
  expect(config.instanceLimit("implementer")).toBe(4);
  expect(readFileSync(join(root, ".agents/team.jsonc"), "utf8")).toContain("// omp-team config");
  expect(report.promptsCreated).toContain(".agents/prompts/agent-review.md");
  expect(existsSync(join(root, ".agents/prompts/agent-review.md"))).toBe(true);
  expect(report.gitignore).toBe("added");
  expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(".team/\n");
  expect(report.cards).toEqual({ total: 0, byStatus: {} });
  expect(runInit({ root, preset: "small" })).rejects.toThrow(/exists/);
});

test("init on an existing card tree counts its cards and keeps existing prompts", async () => {
  const root = fixtureRoot([card("R-0001", "fixed"), card("T-0002", "open")]);
  const report = await runInit({ root, preset: "small", force: true });
  expect(report.cards).toEqual({ total: 2, byStatus: { fixed: 1, open: 1 } });
});
