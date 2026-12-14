// The card workflow as pure functions: who acts next, who may move/file/edit what. No IO.
import { OWNER } from "../config/load.ts";
import type { CompiledConfig } from "../config/schema.ts";
import { isoNow } from "../shared/time.ts";
import { matches, prefixOf } from "./conditions.ts";
import { type Actor, type Card, type Comment, WorkflowError } from "./types.ts";

export type Delivery = "wake" | "queue";

/** Card fields only the engine writes. */
export const RESERVED_FIELDS = ["id", "status", "by", "at", "note", "comments", "actors"] as const;

const isOwner = (actor: Actor) => actor.role === OWNER;

/** The role that acts next on the card; undefined = nobody (parked, final, or the owner). */
export function nextOwner(config: CompiledConfig, card: Card): { role: string; delivery: Delivery } | undefined {
  for (const rule of config.raw.nextOwner) {
    const statuses = Array.isArray(rule.status) ? rule.status : [rule.status];
    if (!statuses.includes(card.status) || !matches(config, rule.when, card)) continue;
    let role: string | undefined = rule.role;
    if (role === "$assignee") role = card.assignee || undefined;
    else if (role === "$filer") role = config.roleOfPrefix.get(prefixOf(card.id) ?? "");
    if (role === undefined) continue;
    if (role === OWNER) return undefined;
    return { role, delivery: rule.delivery ?? "wake" };
  }
  return undefined;
}

/** The card's `dependsOn` ids (a string or a list of strings; anything else counts as none). */
export function dependencyIds(card: Card): string[] {
  const value = card.dependsOn;
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  return list.filter((id): id is string => typeof id === "string" && id !== "");
}

/**
 * The dependencies holding the card back: listed cards not yet in a `dependsOn.clearedAt` status. Empty when the
 * config has no `dependsOn`, and for ids not on the board.
 */
export function blockers(config: CompiledConfig, card: Card, byId: ReadonlyMap<string, Card>): string[] {
  const cleared = config.raw.dependsOn?.clearedAt;
  if (!cleared) return [];
  return dependencyIds(card).filter((id) => {
    const dep = byId.get(id);
    return dep !== undefined && !cleared.includes(dep.status);
  });
}

/** Rejects a `dependsOn` that is not a list of other existing card ids (only when the config tracks dependencies). */
export function checkDependsOn(config: CompiledConfig, card: Card, exists: (id: string) => boolean): void {
  if (!config.raw.dependsOn || card.dependsOn === undefined) return;
  const value = card.dependsOn;
  if (!Array.isArray(value) || !value.every((id) => typeof id === "string")) {
    throw new WorkflowError('team: dependsOn is a list of card ids, e.g. ["T-0001"]');
  }
  for (const id of value as string[]) {
    if (id === card.id) throw new WorkflowError(`team: ${card.id} cannot depend on itself`);
    if (!exists(id)) throw new WorkflowError(`team: dependsOn: no card ${id}`);
  }
}

/** Statuses the actor may move the card to. */
export function allowedTargets(config: CompiledConfig, actor: Actor, card: Card): string[] {
  if (isOwner(actor)) return config.statuses.filter((s) => s !== card.status);
  const out = new Set<string>();
  for (const t of config.raw.transitions) {
    if (!t.by.includes(actor.role)) continue;
    if (t.from !== "*" && !t.from.includes(card.status)) continue;
    if (!matches(config, t.when, card, actor)) continue;
    for (const s of t.to === "*" ? config.statuses : t.to) if (s !== card.status) out.add(s);
  }
  return config.statuses.filter((s) => out.has(s));
}

function mayAssign(config: CompiledConfig, actor: Actor, card: Pick<Card, "id">): boolean {
  return isOwner(actor) || config.assigners.has(actor.role) || config.roleOfPrefix.get(prefixOf(card.id) ?? "") === actor.role;
}

function checkAssignee(config: CompiledConfig, assignee: string) {
  if (!config.roles.has(assignee) && assignee !== OWNER) {
    throw new WorkflowError(`team: unknown assignee ${assignee} (roles: ${[...config.roles.keys()].join(", ")}, owner)`);
  }
}

function stamp(card: Card, actor: Actor, to: string, note: string): Card {
  const next: Card = { ...card, status: to, by: actor.role, at: isoNow(), note };
  if (!isOwner(actor)) next.actors = { ...card.actors, [actor.role]: actor.instance };
  return next;
}

export function planMove(config: CompiledConfig, actor: Actor, card: Card, to: string, note: string, assignee?: string | null): Card {
  if (!note?.trim()) throw new WorkflowError("team: a status change needs a note (why)");
  if (!config.statusSet.has(to)) throw new WorkflowError(`team: unknown status ${to} (statuses: ${config.statuses.join(", ")})`);
  if (to === card.status) throw new WorkflowError(`team: ${card.id} is already ${to}`);
  const allowed = allowedTargets(config, actor, card);
  if (!allowed.includes(to)) {
    throw new WorkflowError(
      `team: ${actor.role} may not move ${card.id} from ${card.status} to ${to}. You may move it to: ${allowed.length ? allowed.join(", ") : "nothing"}.`,
    );
  }
  const next = stamp(card, actor, to, note.trim());
  if (assignee !== undefined) {
    if (!mayAssign(config, actor, card)) throw new WorkflowError(`team: ${actor.role} may not set assignee`);
    if (assignee === null || assignee === "") delete next.assignee;
    else {
      checkAssignee(config, assignee);
      next.assignee = assignee;
    }
  }
  return next;
}

export interface CreateInput {
  prefix?: string;
  title: string;
  status: string;
  severity?: string;
  assignee?: string;
  flow?: string;
  fields?: Record<string, unknown>;
  note?: string;
}

/** Statuses `actor` may file a card in, given the card's flow. */
export function createStatuses(config: CompiledConfig, actor: Actor, probe: Pick<Card, "id" | "flow" | "assignee">): string[] {
  if (isOwner(actor)) return config.statuses;
  const out = new Set<string>();
  for (const rule of config.raw.create) {
    if (rule.by.includes(actor.role) && matches(config, rule.when, probe, actor)) rule.status.forEach((s) => out.add(s));
  }
  return config.statuses.filter((s) => out.has(s));
}

export function planCreate(config: CompiledConfig, actor: Actor, input: CreateInput, id: string): Card {
  if (!input.title?.trim()) throw new WorkflowError("team: a card needs a title");
  const prefix = prefixOf(id);
  if (!prefix || !config.roleOfPrefix.has(prefix)) throw new WorkflowError(`team: ${id} has an unknown prefix`);
  const probe = { id, flow: input.flow, assignee: input.assignee };
  const allowed = createStatuses(config, actor, probe);
  if (!allowed.includes(input.status)) {
    throw new WorkflowError(
      `team: ${actor.role} may not file cards as ${input.status}${input.flow ? ` with flow ${input.flow}` : ""} (allowed: ${allowed.length ? allowed.join(", ") : "none"})`,
    );
  }
  for (const key of Object.keys(input.fields ?? {})) {
    if ((RESERVED_FIELDS as readonly string[]).includes(key) || ["title", "severity", "assignee", "flow"].includes(key)) {
      throw new WorkflowError(`team: fields.${key} is not allowed here (use the dedicated parameter, or it is engine-owned)`);
    }
  }
  if (input.assignee) checkAssignee(config, input.assignee);
  const card: Card = {
    id,
    title: input.title.trim(),
    ...(input.severity ? { severity: input.severity } : {}),
    status: input.status,
    by: actor.role,
    at: isoNow(),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(input.assignee ? { assignee: input.assignee } : {}),
    ...(input.flow ? { flow: input.flow } : {}),
    ...input.fields,
  };
  if (!isOwner(actor)) card.actors = { [actor.role]: actor.instance };
  return card;
}

/** The prefix a new card gets: the given one (must be the actor's, unless owner) or the actor's only prefix. */
export function resolvePrefix(config: CompiledConfig, actor: Actor, prefix?: string): string {
  if (isOwner(actor)) {
    if (!prefix) throw new WorkflowError(`team: give prefix (one of ${[...config.roleOfPrefix.keys()].join(", ")})`);
    if (!config.roleOfPrefix.has(prefix)) throw new WorkflowError(`team: unknown prefix ${prefix}`);
    return prefix;
  }
  const mine = config.prefixesOfRole.get(actor.role) ?? [];
  if (prefix) {
    if (!mine.includes(prefix)) throw new WorkflowError(`team: ${actor.role} files cards as ${mine.length ? mine.join(", ") : "nothing"}, not ${prefix}`);
    return prefix;
  }
  if (mine.length === 1) return mine[0]!;
  if (!mine.length) throw new WorkflowError(`team: ${actor.role} has no card prefix and may not file cards`);
  throw new WorkflowError(`team: give prefix (one of ${mine.join(", ")})`);
}

/** Parses a recipient: `role`, `role#N` or `owner`. */
export function parseRecipient(config: CompiledConfig, text: string): { role: string; instance?: number } {
  const m = /^([a-z][a-z0-9-]*)(?:#(\d+))?$/.exec(text.trim());
  const role = m?.[1];
  if (!m || role === undefined) throw new WorkflowError(`team: unknown recipient ${text}`);
  if (role === OWNER && m[2] === undefined) return { role };
  const def = config.roles.get(role);
  if (!def) throw new WorkflowError(`team: unknown recipient ${text} (roles: ${[...config.roles.keys()].join(", ")}, owner)`);
  if (m[2] === undefined) return { role };
  const instance = Number(m[2]);
  if (instance < 1 || instance > def.maxInstances) throw new WorkflowError(`team: unknown recipient ${text} (${role} has ${def.maxInstances} instance(s))`);
  return { role, instance };
}

export function planComment(config: CompiledConfig, actor: Actor, card: Card, text: string, to: string[] = []): Card {
  if (!text?.trim()) throw new WorkflowError("team: a comment needs text");
  const recipients = [...new Set(to.map((t) => t.trim()))];
  recipients.forEach((r) => parseRecipient(config, r));
  const comment: Comment = { by: actor.role, at: isoNow(), text: text.trim(), to: recipients };
  if (!isOwner(actor) && config.instanceLimit(actor.role) > 1) comment.byInstance = actor.instance;
  return { ...card, comments: [...(card.comments ?? []), comment] };
}

export function planUpdate(
  config: CompiledConfig,
  actor: Actor,
  card: Card,
  set: Record<string, unknown> = {},
  unset: string[] = [],
  note?: string,
): Card {
  const keys = [...Object.keys(set), ...unset];
  if (!keys.length) throw new WorkflowError("team: nothing to update (give set or unset)");
  const filer = config.roleOfPrefix.get(prefixOf(card.id) ?? "");
  const next: Card = { ...card };
  let assigneeChanged = false;
  for (const key of keys) {
    if ((RESERVED_FIELDS as readonly string[]).includes(key)) {
      throw new WorkflowError(`team: ${key} is engine-owned (status changes go through team_card_move, comments through team_card_comment)`);
    }
    if (key === "assignee") {
      if (!mayAssign(config, actor, card)) throw new WorkflowError(`team: ${actor.role} may not set assignee`);
      assigneeChanged = true;
      continue;
    }
    if (key === "title" && unset.includes(key)) throw new WorkflowError("team: a card needs a title");
    if (!isOwner(actor) && filer !== actor.role) throw new WorkflowError(`team: only ${filer ?? "the filer"} edits ${key} on ${card.id}`);
  }
  for (const [key, value] of Object.entries(set)) {
    if (key === "assignee") {
      if (value === null || value === "") delete next.assignee;
      else {
        if (typeof value !== "string") throw new WorkflowError("team: assignee must be a role name");
        checkAssignee(config, value);
        next.assignee = value;
      }
      continue;
    }
    next[key] = value;
  }
  for (const key of unset) delete next[key];
  if (note !== undefined) {
    if (!assigneeChanged) throw new WorkflowError("team: note changes only with a status change or together with an assignee change");
    next.note = note.trim();
  }
  return next;
}
