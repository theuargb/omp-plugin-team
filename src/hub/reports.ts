// Run logs for the board's Reports tab. `allure-history`: one Allure run per JSONL line (the lines carry thousands of
// test results), summarised to counts and failing tests.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { HttpError } from "./errors.ts";

export interface RunCard {
  uuid: string;
  name: string;
  timestamp: number;
  counts: Record<string, number>;
  /** fullName of every failed or broken test. */
  failing: string[];
}

interface RawRun {
  uuid?: string;
  name?: string;
  timestamp?: number;
  testResults?: Record<string, { status?: string; fullName?: string; name?: string }>;
}

function inside(root: string, file: string): string {
  const path = resolve(root, file);
  const rel = relative(root, path);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new HttpError(400, `team: report file ${file} is outside the team root`);
  return path;
}

function lines(path: string): string[] {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((l) => l.trim()) : [];
}

function parse(line: string): RawRun | undefined {
  try {
    return JSON.parse(line) as RawRun;
  } catch {
    return undefined;
  }
}

/** Parsed runs per file, reused while the file's size and mtime are unchanged (history files run to many MB). */
const cache = new Map<string, { stamp: string; runs: RunCard[] }>();

/** Newest first. */
export function readRuns(root: string, file: string): RunCard[] {
  const path = inside(root, file);
  if (!existsSync(path)) return [];
  const info = statSync(path);
  const stamp = `${info.size}:${info.mtimeMs}`;
  const hit = cache.get(path);
  if (hit?.stamp === stamp) return hit.runs;
  const runs: RunCard[] = [];
  for (const line of lines(path)) {
    const run = parse(line);
    if (!run?.uuid) continue;
    const counts: Record<string, number> = {};
    const failing: string[] = [];
    for (const result of Object.values(run.testResults ?? {})) {
      const status = result.status ?? "unknown";
      counts[status] = (counts[status] ?? 0) + 1;
      if (status === "failed" || status === "broken") failing.push(result.fullName ?? result.name ?? "?");
    }
    runs.push({ uuid: run.uuid, name: run.name ?? run.uuid, timestamp: run.timestamp ?? 0, counts, failing });
  }
  runs.sort((a, b) => b.timestamp - a.timestamp);
  cache.set(path, { stamp, runs });
  return runs;
}

export function deleteRun(root: string, file: string, uuid: string): void {
  const path = inside(root, file);
  const all = lines(path);
  const kept = all.filter((line) => parse(line)?.uuid !== uuid);
  if (kept.length === all.length) throw new HttpError(404, `team: no run ${uuid}`);
  writeFileSync(path, kept.length ? kept.join("\n") + "\n" : "");
}
