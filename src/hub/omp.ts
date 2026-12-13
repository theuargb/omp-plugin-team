// The omp binary the hub launches, and its session lease check (is a session open in a running omp?).
import { EFFORTS, type Effort } from "../shared/protocol.ts";
import { HttpError } from "./errors.ts";

/** A chat model the board offers for a role, with the thinking levels it supports. */
export interface ModelOption {
  selector: string;
  name: string;
  provider: string;
  efforts: Effort[];
}

interface CatalogModel {
  provider: string;
  kind: string;
  selector: string;
  name: string;
  reasoning?: boolean;
  thinking?: string[] | null;
}

/** The chat models `omp models --json` lists (cwd: the team root, so project model config applies). */
export async function listModels(omp: string, cwd: string): Promise<ModelOption[]> {
  const proc = Bun.spawn([omp, "models", "--json"], { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new HttpError(502, `team: omp models failed: ${stderr.trim() || stdout.trim()}`);
  let models: CatalogModel[];
  try {
    models = (JSON.parse(stdout) as { models: CatalogModel[] }).models;
  } catch {
    throw new HttpError(502, `team: omp models printed no JSON: ${stdout.slice(0, 200)}`);
  }
  const known = new Set<string>(EFFORTS);
  return models
    .filter((m) => m.kind === "chat")
    .map((m) => ({
      selector: m.selector,
      name: m.name,
      provider: m.provider,
      efforts: m.reasoning ? (["off", ...(m.thinking ?? []).filter((t) => known.has(t))] as Effort[]) : [],
    }));
}

/** `OMP_TEAM_OMP` overrides PATH lookup (tests, unusual installs). */
export function ompPath(): string | undefined {
  return process.env.OMP_TEAM_OMP || Bun.which("omp") || undefined;
}

/** The ids among `ids` a running omp holds. */
export function leaseHeld(omp: string, ids: string[]): Set<string> {
  const out = Bun.spawnSync([omp, "session", "lease", "--json", "--", ...ids], { stdout: "pipe", stderr: "pipe" });
  const stdout = out.stdout.toString();
  const fail = () => new HttpError(500, `team: omp session lease failed: ${out.stderr.toString().trim() || stdout.trim()}`);
  if (out.exitCode !== 0) throw fail();
  let held: unknown;
  try {
    held = (JSON.parse(stdout) as { held?: unknown }).held;
  } catch {
    throw fail();
  }
  if (!Array.isArray(held)) throw fail();
  return new Set(held.map(String));
}
