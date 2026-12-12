// Reads and cross-checks .agents/team.jsonc.
import { readFileSync } from "node:fs";
import { type ParseError, parse, printParseErrorCode } from "jsonc-parser";
import { nextFire, parseCron } from "../schedule/cron.ts";
import { configPath } from "../shared/paths.ts";
import {
  type Column,
  type CompiledConfig,
  type Condition,
  configSchema,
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

export function loadConfig(root: string): CompiledConfig {
  const file = configPath(root);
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
    roles.set(name, { name, ...def, maxInstances: def.maxInstances ?? 1 });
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
      maxTime: s.maxTime ?? "2h",
      catchUp: s.catchUp ?? true,
      enabled: s.enabled ?? true,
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
    boardPort: raw.board?.port ?? 7420,
    tmuxSession: raw.board?.tmuxSession ?? "team",
    resources,
    policy,
    ownerPolicy: raw.ownerPolicy ?? "allow",
    reports: new Map(Object.entries(raw.reports ?? {})),
    schedules,
    notify: { desktop: raw.notify?.desktop ?? true, command: raw.notify?.command, stuckMinutes: raw.notify?.stuckMinutes },
    instanceLimit: (name) => roles.get(name)?.maxInstances ?? 0,
  };
}
