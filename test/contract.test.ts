import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config/load.ts";
import { renderContract } from "../src/contract/render.ts";
import { STARTER } from "./helpers.ts";

const config = parseConfig(readFileSync(STARTER, "utf8").replace('"stateDir": ".team",', '"stateDir": ".team", "handbook": "team.md",'));
const tempRoot = () => mkdtempSync(join(tmpdir(), "omp-team-contract-"));

describe("contract handbook", () => {
  test("the handbook follows the role prompt in every contract", () => {
    const root = tempRoot();
    writeFileSync(join(root, "team.md"), "# Team handbook\n\nHANDBOOK-MARKER\n");
    for (const actor of [{ role: "qa", instance: 1 }, { role: "implementer", instance: 2 }]) {
      const text = renderContract(config, root, actor);
      expect(text).toContain("HANDBOOK-MARKER");
      expect(text.indexOf("HANDBOOK-MARKER")).toBeLessThan(text.indexOf("## Rules of the board"));
    }
  });

  test("worktree roles get their checkout; every role sees environments with its own permissions", () => {
    const root = tempRoot();
    const implementer = renderContract(config, root, { role: "implementer", instance: 2 });
    expect(implementer).toContain("## Your checkout");
    expect(implementer).toContain("implementer-2 (branch team/implementer-2)");
    expect(implementer).toContain("## Environments");
    expect(implementer).toContain("**dev**");
    expect(implementer).toContain("You may: start, restart.");
    expect(implementer).toContain("defaults to your checkout (implementer#2)");
    const qa = renderContract(config, root, { role: "qa", instance: 1 });
    expect(qa).not.toContain("## Your checkout");
    expect(qa).toContain("You may: start, stop, restart, run, hold.");
    expect(qa).toContain("defaults to your checkout (main)");
    expect(qa).not.toContain("the copy is yours");
  });

  test("a missing handbook is named, not fatal", () => {
    const text = renderContract(config, tempRoot(), { role: "qa", instance: 1 });
    expect(text).toContain("(handbook file team.md is missing)");
    expect(text).toContain("## Rules of the board");
  });
});
