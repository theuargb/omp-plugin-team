import type { CompiledConfig, Condition } from "../config/schema.ts";
import type { Actor, Card } from "./types.ts";

export function prefixOf(id: string): string | undefined {
  return /^([A-Z]+)-\d+$/.exec(id)?.[1];
}

/** All keys of `cond` must hold; an absent condition always holds. Actor-relative keys fail without an actor. */
export function matches(config: CompiledConfig, cond: Condition | undefined, card: Pick<Card, "id" | "flow" | "assignee">, actor?: Actor): boolean {
  if (!cond) return true;
  if (cond.flow !== undefined) {
    if (cond.flow === null ? card.flow !== undefined && card.flow !== null : card.flow !== cond.flow) return false;
  }
  const prefix = prefixOf(card.id);
  if (cond.prefix && (prefix === undefined || !cond.prefix.includes(prefix))) return false;
  if (cond.own !== undefined) {
    const own = actor !== undefined && prefix !== undefined && config.roleOfPrefix.get(prefix) === actor.role;
    if (own !== cond.own) return false;
  }
  if (cond.assignedToMe !== undefined) {
    const mine = actor !== undefined && card.assignee === actor.role;
    if (mine !== cond.assignedToMe) return false;
  }
  if (cond.assignee && !cond.assignee.includes(card.assignee || null)) return false;
  return true;
}

/** The condition in words, for the contract. */
export function describeCondition(cond: Condition | undefined): string {
  if (!cond) return "";
  const parts: string[] = [];
  if (cond.flow !== undefined) parts.push(cond.flow === null ? "no flow" : `flow=${cond.flow}`);
  if (cond.prefix) parts.push(`prefix ∈ {${cond.prefix.join(", ")}}`);
  if (cond.own !== undefined) parts.push(cond.own ? "own card" : "not your card");
  if (cond.assignedToMe !== undefined) parts.push(cond.assignedToMe ? "assigned to you" : "not assigned to you");
  if (cond.assignee) parts.push(`assignee ∈ {${cond.assignee.map((r) => r ?? "none").join(", ")}}`);
  return parts.join(", ");
}
