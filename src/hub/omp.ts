// The omp binary the hub launches, and its session lease check (is a session open in a running omp?).
import { HttpError } from "./errors.ts";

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
