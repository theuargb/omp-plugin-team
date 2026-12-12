import { expect, test } from "bun:test";
import { checkToolCall } from "../src/extension/guard.ts";

const root = "/repo";
const check = (tool: string, input: Record<string, unknown>) => checkToolCall(tool, input, root, root, "reports/cards", (p) => p.replace(/^\[(.+)#[0-9A-F]+\]$/, "$1"));

test("guard blocks direct card writes and allows the rest", () => {
  expect(check("write", { path: "reports/cards/open/T-0001.json" })).toContain("team_card_* tools");
  expect(check("write", { path: "/repo/reports/cards/open/T-0001.json" })).toBeDefined();
  expect(check("edit", { input: "@@:open src/a.ts\n@@:find\nx\n@@:open reports/cards/fixed/R-1.json\n" })).toBeDefined();
  expect(check("bash", { command: "mv reports/cards/open/T-0001.json reports/cards/fixed/" })).toBeDefined();
  expect(check("bash", { command: "echo {} > reports/cards/open/T-0002.json" })).toBeDefined();

  expect(check("write", { path: "src/reports/cards.ts" })).toBeUndefined();
  expect(check("edit", { input: "@@:open src/a.ts\n" })).toBeUndefined();
  expect(check("bash", { command: "ls reports/cards/open | wc -l" })).toBeUndefined();
  expect(check("bash", { command: "jq -c . reports/cards/open/*.json > /tmp/out" })).toBeUndefined();
  expect(check("read", { path: "reports/cards/open/T-0001.json" })).toBeUndefined();
});
