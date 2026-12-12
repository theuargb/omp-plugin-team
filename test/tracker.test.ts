import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFsTracker } from "../src/tracker/fs.ts";
import { TrackerError } from "../src/tracker/types.ts";
import { card, fixtureRoot, starterConfig } from "./helpers.ts";

const config = starterConfig();

describe("fs tracker", () => {
  test("create + move keep the file format: 2-space JSON, trailing newline, no status field", async () => {
    const root = fixtureRoot();
    const tracker = createFsTracker(root, config);
    await tracker.write({ id: "T-0001", title: "x", status: "open", by: "director", at: "a" });
    await tracker.write({ id: "T-0001", title: "x", status: "in-progress", by: "implementer", at: "b" }, "open");
    const text = readFileSync(join(root, "reports/cards/in-progress/T-0001.json"), "utf8");
    expect(text).toBe(JSON.stringify({ id: "T-0001", title: "x", by: "implementer", at: "b" }, null, 2) + "\n");
    expect(await tracker.get("T-0001")).toMatchObject({ status: "in-progress", by: "implementer" });
    expect((await tracker.list()).map((c) => c.id)).toEqual(["T-0001"]);
  });

  test("one id in two folders breaks the tree", async () => {
    const root = fixtureRoot([card("R-0001", "open")]);
    mkdirSync(join(root, "reports/cards/fixed"), { recursive: true });
    writeFileSync(join(root, "reports/cards/fixed/R-0001.json"), JSON.stringify({ id: "R-0001" }));
    const tracker = createFsTracker(root, config);
    expect(tracker.list()).rejects.toThrow(TrackerError);
    expect(tracker.list()).rejects.toThrow(/is in both/);
  });

  test("a folder that is no status breaks the tree", async () => {
    const root = fixtureRoot();
    mkdirSync(join(root, "reports/cards/merged"), { recursive: true });
    expect(createFsTracker(root, config).list()).rejects.toThrow(/merged\/ is not a status/);
  });

  test("nextId continues after the highest number across folders", async () => {
    const root = fixtureRoot([card("R-0054", "open"), card("R-0157", "fixed"), card("T-0900", "open")]);
    expect(await createFsTracker(root, config).nextId("R")).toBe("R-0158");
    expect(await createFsTracker(root, config).nextId("BF")).toBe("BF-0001");
  });
});
