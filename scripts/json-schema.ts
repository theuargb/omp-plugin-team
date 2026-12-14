// Writes schema/team.schema.json (editor completion for .agents/team.jsonc) from the zod config schema.
// Run after changing src/config/schema.ts: bun run schema
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { configSchema } from "../src/config/schema.ts";

export const SCHEMA_FILE = join(import.meta.dir, "..", "schema", "team.schema.json");

export function renderJsonSchema(): string {
  const schema = z.toJSONSchema(configSchema, { io: "input", target: "draft-7" });
  return `${JSON.stringify({ ...schema, title: "omp-team config (.agents/team.jsonc)" }, null, 2)}\n`;
}

if (import.meta.main) {
  writeFileSync(SCHEMA_FILE, renderJsonSchema());
  console.log(`wrote ${SCHEMA_FILE}`);
}
