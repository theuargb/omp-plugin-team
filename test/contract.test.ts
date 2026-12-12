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

  test("a missing handbook is named, not fatal", () => {
    const text = renderContract(config, tempRoot(), { role: "qa", instance: 1 });
    expect(text).toContain("(handbook file team.md is missing)");
    expect(text).toContain("## Rules of the board");
  });
});
