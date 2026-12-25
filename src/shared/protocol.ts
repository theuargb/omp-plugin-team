// Wire types between the hub and its clients (omp extension, CLI, board). Dependency-free.

export type DeliveryKind = "message" | "wake" | "queue" | "ping";

/** Thinking levels a role's `effort` may name (omp `--thinking`, minus `auto`/`inherit`). */
export const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/**
 * A role's configured model and effort; null = unset (the session keeps its own).
 * `model` is an omp model role (`@slow`: omp resolves its model, effort and retry fallbacks) or a fixed `provider/id`.
 */
export interface RoleModel {
  model: string | null;
  effort: Effort | null;
}

export const roleModelKey = (m: RoleModel): string => `${m.model ?? ""}|${m.effort ?? ""}`;

/** The omp model role a `model` setting names (`@slow` → `slow`), if it names one. */
export const modelRoleOf = (model: string | null): string | undefined => (model?.startsWith("@") ? model.slice(1) : undefined);

/** omp flags a role session launches with: `--model @<role>` binds it to that omp model role from its first turn. */
export const launchModelArgs = (model: string | null): string[] => {
  const role = modelRoleOf(model);
  return role ? ["--model", `@${role}`] : [];
};

/** omp flags that open the plan's session. */
export const launchSessionArgs = (plan: Pick<LaunchPlan, "sessionId" | "fork">): string[] => [
  ...(plan.fork ? ["--fork", plan.fork] : []),
  "--session-id",
  plan.sessionId,
];

export interface Delivery {
  id: string;
  kind: DeliveryKind;
  content: string;
}

/** Browser answers refer to field and option positions, never to tool-supplied keys. */
export type AskInput =
  | { kind: "text"; text: string }
  | { kind: "choice"; checked: number[]; other?: string; notes?: { index: number; text: string }[] }
  | { kind: "card"; verdict: boolean | null; note?: string };
export type AskDecision = { action: "cancel" } | { action: "submit"; inputs: AskInput[] };
export type AskReply =
  | { action: "cancel" }
  | {
      action: "submit";
      data: Record<string, string | number | boolean | string[]>;
      notes?: { name: string; question: string; option: string; value?: string | boolean; text: string }[];
    };
export type AskField = { question: string; context: string } & (
  | { kind: "text"; type: string; value: string; placeholder: string; required: boolean; multiline: boolean }
  | { kind: "choice"; multi: boolean; select: boolean; other: boolean; required: boolean; options: { label: string; checked: boolean; disabled: boolean }[] }
  | { kind: "card"; yes: string; no: string }
);
export interface BoardAsk {
  id: string;
  label: string;
  role: string;
  instance: number;
  at: string;
  fields: AskField[];
  hasMedia: boolean;
}

export interface RegisterRequest {
  sessionId: string;
  pid: number;
  role: string;
  preferredInstance?: number;
  /** The session's working directory (a worktree role binds in its worktree). */
  cwd?: string;
  /** ISO start of the turn in progress: a session re-registering mid-turn (hub restart) stays busy. */
  busySince?: string;
}

export interface RegisterResponse {
  key: string;
  instance: number;
  label: string;
  titlePrefix: string;
  trackerDir: string;
  model: RoleModel;
}

/** A long poll's answer: deliveries, plus the role's model setting (it ends early when that changed). */
export interface PollResponse {
  deliveries: Delivery[];
  model: RoleModel;
  /** The owner asked this omp to end its turn or exit. */
  control?: SessionControl;
}

export type SessionControl = "stop" | "interrupt";

/** `retrying`: omp waits to repeat a failed model request (a rate limit), until about `until`. `error`: the turn ended on it. */
export interface SessionProblem {
  kind: "retrying" | "error";
  text: string;
  /** ISO. */
  until?: string;
}

export interface Health {
  version: string;
  root: string;
  socket: string;
  board?: string;
  configError?: string;
  trackerError?: string;
}

/** A project the machine hub serves; `color` indexes the board's project palette. */
export interface ProjectView {
  id: string;
  name: string;
  root: string;
  color: number;
  sessions: number;
  busy: number;
  asks: number;
  configError?: string;
  trackerError?: string;
}

/** The machine hub (one per user): its endpoints and every project it serves. */
export interface DaemonHealth {
  version: string;
  pid: number;
  socket: string;
  board?: string;
  projects: ProjectView[];
}

/** Socket request headers naming the project a client talks about (its team root and config file). */
export const ROOT_HEADER = "x-omp-team-root";
export const CONFIG_HEADER = "x-omp-team-config";

export interface WhoEntry {
  label: string;
  role: string;
  instance: number;
  pid: number;
  busy: boolean;
  /** ISO time the current turn started (busy only). */
  busySince?: string;
  pending: number;
  /** The model (`provider/id`) and thinking level the session last reported. */
  model?: string;
  effort?: string;
  problem?: SessionProblem;
}

export interface WhoResponse {
  sessions: WhoEntry[];
  /** Roles with no live session, with their pending inbox count. */
  idleRoles: { role: string; pending: number }[];
}

export interface PolicyCheckRequest {
  /** Session key of a bound session; absent = an unbound (owner) session. */
  key?: string;
  command: string;
  /** The call comes from a subagent. */
  sub?: boolean;
}

export type PolicyCheckResponse = { action: "allow" } | { action: "block"; reason: string } | { action: "rewrite"; command: string };

/** The omp session `omp-team start`, the board or a schedule opens for a role instance. */
export interface LaunchPlan {
  role: string;
  instance: number;
  label: string;
  sessionId: string;
  /** true: the roster's session for this slot; false: a fresh id. */
  resumed: boolean;
  /** The seed session file a new context of a seeded role forks. */
  fork?: string;
  /** Where the session runs: the slot's worktree, else the team root. */
  cwd: string;
}

export interface RosterView {
  role: string;
  instance: number;
  sessionId: string;
  at: string;
  label: string;
  /** pid of the live session in this slot, if any. */
  live: number | null;
}

export interface SendResponse {
  status: "delivered" | "queued";
  detail: string;
}
