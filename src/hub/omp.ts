// The omp binary the hub launches, and its session lease check (is a session open in a running omp?).
import { CHAT_MODEL_ROLE_IDS, KIND_ROLE_IDS } from "@oh-my-pi/pi-coding-agent/modes/view-model/overlays/model-browser";
import { HttpError } from "./errors.ts";

/** An omp model role a team role can run on (`@<role>`): omp resolves it, its effort and its retry fallbacks. */
export interface ModelRoleOption {
  role: string;
  /** The role's `modelRoles` value; absent: omp picks the role's model automatically. */
  assigned?: string;
}

/** omp's chat model roles: the built-ins, then custom roles `modelRoles` assigns (cwd: the team root, so project config applies). */
export async function listModelRoles(omp: string, cwd: string): Promise<ModelRoleOption[]> {
  const proc = Bun.spawn([omp, "config", "get", "modelRoles", "--json"], { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new HttpError(502, `team: omp config get modelRoles failed: ${stderr.trim() || stdout.trim()}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new HttpError(502, `team: omp config get modelRoles printed no JSON: ${stdout.slice(0, 200)}`);
  }
  const value = parsed && typeof parsed === "object" && "value" in parsed ? parsed.value : undefined;
  const assigned: Record<string, unknown> = value && typeof value === "object" ? { ...value } : {};
  const kinds = new Set<string>(KIND_ROLE_IDS);
  const roles = [...new Set<string>([...CHAT_MODEL_ROLE_IDS, ...Object.keys(assigned).filter((r) => !kinds.has(r))])];
  return roles.map((role) => (typeof assigned[role] === "string" ? { role, assigned: assigned[role] } : { role }));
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

/** As long as omp caches a report. The board re-asks on every live change, and providers rate-limit their usage endpoint. */
const USAGE_TTL_MS = 5 * 60_000;

/** Every authenticated omp account with its usage limits (`omp usage`), cached; one read at a time. */
export class UsageCache {
  private cache?: { at: number; view: UsageView };
  private inflight?: Promise<UsageView>;

  constructor(private readonly cwd: string) {}

  async get(refresh: boolean): Promise<UsageView> {
    if (!refresh && this.cache && Date.now() - this.cache.at < USAGE_TTL_MS) return this.cache.view;
    const omp = ompPath();
    if (!omp) throw new HttpError(501, "team: omp not found on the hub's PATH");
    if (this.inflight) {
      const view = await this.inflight;
      if (!refresh) return view;
    }
    const read = readUsage(omp, this.cwd, refresh);
    this.inflight = read;
    try {
      const view = await read;
      this.cache = { at: Date.now(), view };
      return view;
    } finally {
      if (this.inflight === read) this.inflight = undefined;
    }
  }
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
