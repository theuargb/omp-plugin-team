// Shared types of team environments (hub supervisor, wire protocol, board). Dependency-free.

export type EnvAction = "start" | "stop" | "restart" | "run" | "hold" | "release";
export const ENV_ACTIONS: readonly EnvAction[] = ["start", "stop", "restart", "run", "hold", "release"];

/** Who acts on an environment. `checkout`: the actor's worktree slot label (`implementer#2`, `review`) or `main`. */
export interface EnvActor {
  role: string;
  instance: number;
  label: string;
  checkout: string;
}

export interface EnvRequest {
  /** Copy name (`dev`, `game@implementer-2`) or environment id; omitted only when one environment exists. */
  env?: string;
  action: EnvAction;
  service?: string;
  task?: string;
  /** Checkout to serve: `main` or a worktree slot label. Default: the actor's own checkout. */
  from?: string;
  reason?: string;
}

export type ServicePhase = "stopped" | "starting" | "running" | "stopping" | "failed";

export interface ServiceState {
  phase: ServicePhase;
  /** Process group leader of a non-detached service. */
  pid?: number;
  since?: string;
  exitCode?: number;
  detail?: string;
}

/** The checkout a copy serves. */
export interface EnvSource {
  label: string;
  checkout: string;
  commit: string;
  dirty: boolean;
}

export interface EnvRequester {
  label: string;
  role: string;
  instance: number;
}

export interface EnvHolder extends EnvRequester {
  /** Its session went away at this time (dropped 2 min later). */
  goneSince?: string;
}

/** Others' changes to the copy queue until every holder released it or `until` passed. */
export interface EnvHold {
  holders: EnvHolder[];
  reason: string;
  since: string;
  until: string;
  /** Given by the hub with a finished op, not asked for. */
  turn?: true;
}

export interface EnvOp {
  id: string;
  copy: string;
  action: Exclude<EnvAction, "hold" | "release">;
  service?: string;
  task?: string;
  from: string;
  requesters: EnvRequester[];
  /** Requesters that got the result inline (wait) and get no message. */
  waited: string[];
  reason?: string;
  /** `waiting`: first in the queue, but its locks are not free yet; the copy is still untouched. */
  state: "queued" | "waiting" | "running" | "done" | "failed";
  queuedAt: string;
  /** When it got its locks and began to change the copy. */
  startedAt?: string;
  endedAt?: string;
  result?: string;
  /** Latest progress line (e.g. waiting for a lock). */
  progress?: string;
}

/** What `team_env`, the CLI and the board show per copy. */
export interface EnvView {
  copy: string;
  env: string;
  slot: number;
  /** Worktree slot that owns a per-worktree copy. */
  owner?: string;
  description?: string;
  url?: string;
  source?: EnvSource;
  hold?: EnvHold;
  services: { name: string; phase: ServicePhase; pid?: number; since?: string; detail?: string; dependsOn: string[] }[];
  tasks: { name: string; description?: string; last?: { at: string; ok: boolean; exitCode?: number } }[];
  queue: { id: string; action: string; target?: string; from: string; by: string[]; state: EnvOp["state"]; progress?: string }[];
  recent: { at: string; action: string; target?: string; by: string[]; state: EnvOp["state"]; result: string }[];
  /** Actions the viewing actor may take (absent for the owner: everything). */
  may?: string[];
}

export interface EnvActionResponse {
  op?: EnvOp;
  text: string;
}
