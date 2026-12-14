// Reports for the board's Reports tab. `allure-history`: one Allure run per JSONL line (the lines carry thousands of
// test results), summarised to counts and failing tests. `files`: a folder of report files (markdown, logs, JSON,
// images) listed newest first and read one at a time.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, relative, resolve } from "node:path";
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

export interface ReportFile {
  /** Relative to the report's dir. */
  path: string;
  size: number;
  mtime: number;
}

/** Newest files kept in a listing. */
const MAX_FILES = 500;
/** Text shown of a file; logs past this show their tail. */
const MAX_TEXT = 512 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

/** Files under `dir` matching `glob` (default all), newest first, at most MAX_FILES. */
export function listReportFiles(root: string, dir: string, glob = "**/*"): ReportFile[] {
  const base = inside(root, dir);
  if (!existsSync(base)) return [];
  const out: ReportFile[] = [];
  for (const path of new Bun.Glob(glob).scanSync({ cwd: base, onlyFiles: true })) {
    const info = statSync(resolve(base, path));
    out.push({ path, size: info.size, mtime: info.mtimeMs });
  }
  out.sort((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path));
  return out.slice(0, MAX_FILES);
}

/** One file of a `files` report: images as bytes, anything else as text (the tail past MAX_TEXT). */
export async function readReportFile(root: string, dir: string, glob: string | undefined, file: string): Promise<Response> {
  const base = inside(root, dir);
  const path = inside(base, file);
  const rel = relative(base, path);
  if (!existsSync(path) || !statSync(path).isFile() || !new Bun.Glob(glob ?? "**/*").match(rel)) throw new HttpError(404, `team: no report file ${file}`);
  const image = IMAGE_TYPES[extname(path).toLowerCase()];
  const headers = { "cache-control": "no-store" };
  if (image) return new Response(Bun.file(path), { headers: { ...headers, "content-type": image } });
  const size = statSync(path).size;
  const text = await Bun.file(path)
    .slice(Math.max(0, size - MAX_TEXT))
    .text();
  return new Response(size > MAX_TEXT ? `… (last ${MAX_TEXT / 1024} KiB of ${Math.round(size / 1024)} KiB)\n${text}` : text, {
    headers: { ...headers, "content-type": "text/plain; charset=utf-8" },
  });
}

export function deleteRun(root: string, file: string, uuid: string): void {
  const path = inside(root, file);
  const all = lines(path);
  const kept = all.filter((line) => parse(line)?.uuid !== uuid);
  if (kept.length === all.length) throw new HttpError(404, `team: no run ${uuid}`);
  writeFileSync(path, kept.length ? kept.join("\n") + "\n" : "");
}
