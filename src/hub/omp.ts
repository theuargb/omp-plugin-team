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

/** One usage window of an account: how much of it is spent and when it resets. */
export interface UsageLimit {
  label: string;
  usedFraction: number;
  status: string;
  resetsAt?: string;
}

export interface UsageAccount {
  provider: string;
  account: string;
  plan?: string;
  limits: UsageLimit[];
}

/** The omp accounts on this machine and their usage limits, as `omp usage --json` reports them. */
export interface UsageView {
  at: string;
  accounts: UsageAccount[];
  /** Logged-in accounts the provider reports no usage for. */
  withoutUsage: { provider: string; account: string }[];
  /** Providers whose every account has a window used up. */
  exhaustedProviders: string[];
}

interface RawLimit {
  label?: string;
  status?: string;
  window?: { label?: string; resetsAt?: number };
  amount?: { used?: number; limit?: number; usedFraction?: number };
}

interface RawReport {
  provider: string;
  limits?: RawLimit[];
  metadata?: { email?: string; accountId?: string; credentialId?: number; planType?: string | null };
}

interface RawUsage {
  generatedAt?: number;
  reports?: RawReport[];
  accountsWithoutUsage?: { provider: string; type?: string; email?: string; accountId?: string }[];
  capacity?: Record<string, { remainingAccounts?: number }[]>;
}

const fraction = (a: RawLimit["amount"]): number => {
  const f = a?.usedFraction ?? (a?.used !== undefined && a.limit ? a.used / a.limit : 0);
  return Math.min(1, Math.max(0, f));
};

/** `omp usage --json` (after `omp usage invalidate` when `refresh`), cwd = the team root. */
export async function readUsage(omp: string, cwd: string, refresh: boolean): Promise<UsageView> {
  if (refresh) await Bun.spawn([omp, "usage", "invalidate"], { cwd, stdout: "ignore", stderr: "ignore" }).exited;
  const signal = AbortSignal.timeout(30_000);
  const proc = Bun.spawn([omp, "usage", "--json"], { cwd, stdout: "pipe", stderr: "pipe", signal });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (signal.aborted) throw new HttpError(504, "team: omp usage timed out");
  if (code !== 0) throw new HttpError(502, `team: omp usage failed: ${stderr.trim() || stdout.trim()}`);
  let raw: RawUsage;
  try {
    raw = JSON.parse(stdout) as RawUsage;
  } catch {
    throw new HttpError(502, `team: omp usage printed no JSON: ${stdout.slice(0, 200)}`);
  }
  const accounts = (raw.reports ?? [])
    .map((r) => ({
      provider: r.provider,
      account: r.metadata?.email ?? r.metadata?.accountId ?? `credential ${r.metadata?.credentialId ?? "?"}`,
      plan: r.metadata?.planType ?? undefined,
      limits: (r.limits ?? []).map((l) => ({
        label: l.window?.label ?? l.label ?? "",
        usedFraction: fraction(l.amount),
        status: l.status ?? "ok",
        resetsAt: l.window?.resetsAt ? new Date(l.window.resetsAt).toISOString() : undefined,
      })),
    }))
    .sort((a, b) => a.provider.localeCompare(b.provider) || a.account.localeCompare(b.account));
  return {
    at: new Date(raw.generatedAt ?? Date.now()).toISOString(),
    accounts,
    withoutUsage: (raw.accountsWithoutUsage ?? []).map((e) => ({ provider: e.provider, account: e.email ?? e.accountId ?? e.type ?? "account" })),
    exhaustedProviders: Object.entries(raw.capacity ?? {})
      .filter(([, windows]) => windows.some((w) => (w.remainingAccounts ?? 1) <= 0.001))
      .map(([provider]) => provider),
  };
}

/** tmux on the current PATH (`Bun.which` alone uses the PATH the process started with). */
export function tmuxPath(): string | null {
  return Bun.which("tmux", { PATH: process.env.PATH ?? "" });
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
