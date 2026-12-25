// Reads and cross-checks .agents/team.jsonc.
import { readFileSync } from "node:fs";
import { type ParseError, parse, printParseErrorCode } from "jsonc-parser";
import { nextFire, parseCron } from "../schedule/cron.ts";
import { configPath } from "../shared/paths.ts";
import { parseDuration } from "../shared/time.ts";
import {
  type Column,
  type CompiledConfig,
  type Condition,
  configSchema,
  type EnvDef,
  type PolicyRule,
  type RawConfig,
  type ResourceDef,
  type RoleDef,
  type ScheduleDef,
} from "./schema.ts";

export class ConfigError extends Error {}

export const OWNER = "owner";

function pathText(path: readonly PropertyKey[]): string {
  return path.map((p, i) => (typeof p === "number" ? `[${p}]` : i === 0 ? String(p) : `.${String(p)}`)).join("");
}

function lineCol(text: string, offset: number): string {
  const before = text.slice(0, offset).split("\n");
  return `${before.length}:${before.at(-1)!.length + 1}`;
}

/** Parses team.jsonc text; `source` names the file in errors. */
export function parseConfig(text: string, source = "team.jsonc"): CompiledConfig {
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true });
  if (errors.length) {
    const e = errors[0]!;
    throw new ConfigError(`${source}:${lineCol(text, e.offset)} ${printParseErrorCode(e.error)}`);
  }
  const result = configSchema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    throw new ConfigError(`${source}: ${pathText(issue.path) || "(root)"}: ${issue.message}`);
  }
  return compile(result.data, source);
}

export function loadConfig(root: string, file = configPath(root)): CompiledConfig {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new ConfigError(`${file} not found (run: omp-team init)`);
  }
  return parseConfig(text, file);
}

function compile(raw: RawConfig, source: string): CompiledConfig {
  const fail = (where: string, message: string): never => {
    throw new ConfigError(`${source}: ${where}: ${message}`);
  };
  const roles = new Map<string, RoleDef>();
  const tags = new Map<string, string>();
  for (const [name, def] of Object.entries(raw.roles)) {
    if (name === OWNER) fail(`roles.${name}`, `"owner" is reserved for the human`);
    const other = tags.get(def.tag);
    if (other) fail(`roles.${name}.tag`, `tag ${def.tag} is also used by ${other}`);
    tags.set(def.tag, name);
    if (def.cards !== undefined && !def.seed) fail(`roles.${name}.cards`, "cards needs seed");
    if (def.seed && !raw.checklist) fail(`roles.${name}.seed`, "seed needs checklist");
    roles.set(name, {
      name,
      ...def,
      maxInstances: def.maxInstances ?? 1,
      worktree: def.worktree ?? false,
      whenStopped: def.whenStopped ?? "queue",
      cards: def.cards ?? 1,
    });
  }
  if (!roles.size) fail("roles", "at least one role is needed");

  const statuses = raw.statuses.map((s) => s.id);
  const statusSet = new Set(statuses);
  if (statusSet.size !== statuses.length) fail("statuses", "duplicate status id");

  const role = (where: string, name: string, allowOwner = false) => {
    if (!(roles.has(name) || (allowOwner && name === OWNER))) fail(where, `unknown role "${name}" (roles: ${[...roles.keys()].join(", ")})`);
  };
  const status = (where: string, id: string) => {
    if (!statusSet.has(id)) fail(where, `unknown status "${id}" (statuses: ${statuses.join(", ")})`);
  };
  const condition = (where: string, cond: Condition | undefined) => {
    for (const [i, p] of (cond?.prefix ?? []).entries()) if (!(p in raw.prefixes)) fail(`${where}.prefix[${i}]`, `unknown prefix "${p}"`);
    for (const [i, r] of (cond?.assignee ?? []).entries()) if (r !== null) role(`${where}.assignee[${i}]`, r, true);
  };

  const roleOfPrefix = new Map<string, string>();
  const prefixesOfRole = new Map<string, string[]>();
  for (const [prefix, owner] of Object.entries(raw.prefixes)) {
    role(`prefixes.${prefix}`, owner);
    roleOfPrefix.set(prefix, owner);
    prefixesOfRole.set(owner, [...(prefixesOfRole.get(owner) ?? []), prefix]);
  }

  raw.transitions.forEach((t, i) => {
    t.by.forEach((r, j) => role(`transitions[${i}].by[${j}]`, r));
    for (const key of ["from", "to"] as const) {
      const list = t[key];
      if (list !== "*") list.forEach((s, j) => status(`transitions[${i}].${key}[${j}]`, s));
    }
    condition(`transitions[${i}].when`, t.when);
  });
  raw.create.forEach((c, i) => {
    c.by.forEach((r, j) => role(`create[${i}].by[${j}]`, r));
    c.status.forEach((s, j) => status(`create[${i}].status[${j}]`, s));
    condition(`create[${i}].when`, c.when);
  });
  raw.nextOwner.forEach((n, i) => {
    (Array.isArray(n.status) ? n.status : [n.status]).forEach((s) => status(`nextOwner[${i}].status`, s));
    if (n.role === "$filer" && roleOfPrefix.size === 0) fail(`nextOwner[${i}].role`, "$filer needs prefixes");
    if (!n.role.startsWith("$")) role(`nextOwner[${i}].role`, n.role, true);
    condition(`nextOwner[${i}].when`, n.when);
  });
  (raw.assigners ?? []).forEach((r, i) => role(`assigners[${i}]`, r));
  raw.dependsOn?.clearedAt.forEach((s, i) => status(`dependsOn.clearedAt[${i}]`, s));
  if (raw.checklist) {
    const { doing, waits, done, proposals, reviewers } = raw.checklist;
    status("checklist.doing", doing);
    waits.forEach((s, i) => status(`checklist.waits[${i}]`, s));
    done.forEach((s, i) => status(`checklist.done[${i}]`, s));
    proposals.forEach((r, i) => role(`checklist.proposals[${i}]`, r));
    reviewers.forEach((r, i) => role(`checklist.reviewers[${i}]`, r));
  }
  for (const [verb, def] of Object.entries(raw.verbs ?? {})) {
    def.to?.forEach((r, j) => role(`verbs.${verb}.to[${j}]`, r));
    def.from?.forEach((r, j) => role(`verbs.${verb}.from[${j}]`, r));
  }

  const columns: Column[] = raw.board?.columns
    ? raw.board.columns.map((c, i) => {
        const entries = c.statuses.map((s) => (typeof s === "string" ? { status: s } : s));
        entries.forEach((e, j) => status(`board.columns[${i}].statuses[${j}]`, e.status));
        c.drop?.forEach((d, j) => status(`board.columns[${i}].drop[${j}]`, d.status));
        return { id: c.id, label: c.label, statuses: entries, drop: c.drop };
      })
    : statuses.map((s) => ({ id: s, label: s, statuses: [{ status: s }] }));

  const resources = new Map<string, ResourceDef>(
    Object.entries(raw.resources ?? {}).map(([name, r]) => [name, { capacity: r.capacity ?? 1, scope: r.scope ?? "machine", description: r.description }]),
  );
  const regex = (where: string, source: string): RegExp => {
    try {
      return new RegExp(source);
    } catch (error) {
      return fail(where, `invalid regex: ${(error as Error).message}`);
    }
  };
  const policy: PolicyRule[] = (raw.policy ?? []).map((p, i) => {
    const where = `policy[${i}]`;
    const match = regex(`${where}.match`, p.match);
    const unless = p.unless === undefined ? undefined : regex(`${where}.unless`, p.unless);
    p.allow?.forEach((r, j) => role(`${where}.allow[${j}]`, r, true));
    if (p.lock !== undefined && !resources.has(p.lock)) {
      fail(`${where}.lock`, `unknown resource "${p.lock}" (resources: ${[...resources.keys()].join(", ") || "none"})`);
    }
    if (p.allow === undefined && !p.mainOnly && p.lock === undefined) fail(where, "a rule needs allow, mainOnly or lock");
    return {
      index: i,
      match,
      unless,
      allow: p.allow ? new Set(p.allow) : undefined,
      mainOnly: p.mainOnly ?? false,
      lock: p.lock,
      description: p.description ?? `commands matching /${p.match}/`,
      reason: p.reason,
    };
  });

  const schedules = new Map<string, ScheduleDef>();
  for (const [id, s] of Object.entries(raw.schedules ?? {})) {
    role(`schedules.${id}.role`, s.role);
    const cron = (() => {
      try {
        const parsed = parseCron(s.cron);
        nextFire(parsed, new Date());
        return parsed;
      } catch (error) {
        return fail(`schedules.${id}.cron`, (error as Error).message);
      }
    })();
    schedules.set(id, {
      id,
      role: s.role,
      cron,
      cronText: s.cron.trim(),
      prompt: s.prompt,
      whenStopped: s.whenStopped ?? "start",
      catchUp: s.catchUp ?? true,
      enabled: s.enabled ?? true,
    });
  }

  const resource = (where: string, name: string | undefined) => {
    if (name !== undefined && !resources.has(name)) {
      fail(where, `unknown resource "${name}" (resources: ${[...resources.keys()].join(", ") || "none"})`);
    }
  };
  resource("worktrees.setupLock", raw.worktrees?.setupLock);
  const worktreeRoles = [...roles.values()].some((r) => r.worktree);

  /** Names in dependency order (dependencies first, ties in declaration order); fails on unknown names and cycles. */
  const ordered = (where: string, deps: Map<string, string[]>): string[] => {
    const out: string[] = [];
    const state = new Map<string, "visiting" | "done">();
    const visit = (name: string, path: string[]) => {
      if (state.get(name) === "done") return;
      if (state.get(name) === "visiting") fail(where, `dependency cycle: ${[...path, name].join(" → ")}`);
      state.set(name, "visiting");
      for (const dep of deps.get(name) ?? []) {
        if (!deps.has(dep)) fail(`${where}.${name}.dependsOn`, `unknown "${dep}" (${[...deps.keys()].join(", ")})`);
        visit(dep, [...path, name]);
      }
      state.set(name, "done");
      out.push(name);
    };
    for (const name of deps.keys()) visit(name, []);
    return out;
  };

  const environments = new Map<string, EnvDef>();
  for (const [id, e] of Object.entries(raw.environments ?? {})) {
    const where = `environments.${id}`;
    const services = new Map(
      Object.entries(e.services).map(([name, s]) => {
        const at = `${where}.services.${name}`;
        if (s.detached && (!s.check || !s.stop)) fail(at, "a detached service needs check and stop");
        resource(`${at}.startLock`, s.startLock);
        return [
          name,
          {
            name,
            description: s.description,
            start: s.start,
            ready: s.ready,
            readyTimeoutMs: parseDuration(s.readyTimeout ?? "10m"),
            stop: s.stop,
            detached: s.detached ?? false,
            check: s.check,
            dependsOn: s.dependsOn ?? [],
            startLock: s.startLock,
          },
        ] as const;
      }),
    );
    if (!services.size) fail(`${where}.services`, "at least one service is needed");
    const tasks = new Map(
      Object.entries(e.tasks ?? {}).map(([name, t]) => {
        resource(`${where}.tasks.${name}.lock`, t.lock);
        return [
          name,
          {
            name,
            description: t.description,
            command: t.command,
            dependsOn: t.dependsOn ?? [],
            services: t.services ?? "keep",
            lock: t.lock,
            timeoutMs: parseDuration(t.timeout ?? "1h"),
          },
        ] as const;
      }),
    );
    const serviceOrder = ordered(`${where}.services`, new Map([...services].map(([n, s]) => [n, s.dependsOn])));
    ordered(`${where}.tasks`, new Map([...tasks].map(([n, t]) => [n, t.dependsOn])));
    const access = new Map<string, Set<string>>();
    for (const [key, list] of Object.entries(e.access ?? {})) {
      list.forEach((r, j) => role(`${where}.access.${key}[${j}]`, r));
      const task = key.startsWith("run:") ? key.slice(4) : undefined;
      if (task !== undefined && !tasks.has(task)) fail(`${where}.access.${key}`, `unknown task "${task}" (tasks: ${[...tasks.keys()].join(", ") || "none"})`);
      access.set(key, new Set(list));
    }
    const copies = e.copies ?? "shared";
    if (copies === "per-worktree" && !worktreeRoles) fail(`${where}.copies`, `"per-worktree" needs a role with worktree: true`);
    if (copies === "per-worktree" && e.turnMinutes) fail(`${where}.turnMinutes`, "turns need a shared copy");
    environments.set(id, {
      id,
      description: e.description,
      url: e.url,
      copies,
      cwd: e.cwd ?? ".",
      env: e.env ?? {},
      services,
      serviceOrder,
      tasks,
      access,
      holdMs: (e.holdMinutes ?? 240) * 60_000,
      turnMs: e.turnMinutes && e.turnMinutes * 60_000,
    });
  }

  return {
    raw,
    trackerDir: raw.tracker.dir,
    stateDir: raw.stateDir,
    handbook: raw.handbook,
    roles,
    statuses,
    statusSet,
    statusDescription: new Map(raw.statuses.map((s) => [s.id, s.description])),
    roleOfPrefix,
    prefixesOfRole,
    assigners: new Set(raw.assigners ?? []),
    columns,
    tmuxSession: raw.board?.tmuxSession ?? "team",
    resources,
    policy,
    ownerPolicy: raw.ownerPolicy ?? "allow",
    reports: new Map(Object.entries(raw.reports ?? {})),
    schedules,
    notify: { desktop: raw.notify?.desktop ?? true, command: raw.notify?.command, stuckMinutes: raw.notify?.stuckMinutes },
    environments,
    worktrees: {
      dir: raw.worktrees?.dir,
      base: raw.worktrees?.base,
      setup: raw.worktrees?.setup,
      setupWhen: raw.worktrees?.setupWhen ?? [],
      setupLock: raw.worktrees?.setupLock,
    },
    instanceLimit: (name) => roles.get(name)?.maxInstances ?? 0,
  };
}
