import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SCHEMA_FILE, renderJsonSchema } from "../scripts/json-schema.ts";

test("schema/team.schema.json matches the zod config schema (regenerate: bun run schema)", () => {
  expect(readFileSync(SCHEMA_FILE, "utf8")).toBe(renderJsonSchema());
});
