import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../src/config/load.ts";
import type { CompiledConfig } from "../src/config/schema.ts";

export const STARTER = join(import.meta.dir, "fixtures", "starter.jsonc");
export const presetFile = (preset: string) => join(import.meta.dir, "..", "presets", `${preset}.jsonc`);

export function starterConfig(): CompiledConfig {
  return parseConfig(readFileSync(STARTER, "utf8"), "starter.jsonc");
}

/** A team root with the starter config and the given cards (`status` = folder). */
export function fixtureRoot(cards: Record<string, unknown>[] = []): string {
  const root = mkdtempSync(join(tmpdir(), "omp-team-test-"));
  mkdirSync(join(root, ".agents"), { recursive: true });
  // No desktop notifications from test hubs.
  const config = readFileSync(STARTER, "utf8").replace('"port": 7420', '"port": 0').replace('"notify": { "desktop": true }', '"notify": { "desktop": false }');
  writeFileSync(join(root, ".agents", "team.jsonc"), config);
  for (const card of cards) {
    const { status, ...body } = card;
    const dir = join(root, "reports", "cards", String(status));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${String(body.id)}.json`), JSON.stringify(body, null, 2) + "\n");
  }
  return root;
}

export const card = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `card ${id}`,
  status,
  by: "director",
  at: "2026-12-01T10:00:00Z",
  ...extra,
});
