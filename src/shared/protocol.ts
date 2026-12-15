// Wire types between the hub and its clients (omp extension, CLI, board). Dependency-free.

export type DeliveryKind = "message" | "wake" | "queue" | "ping";

/** Thinking levels a role's `effort` may name (omp `--thinking`, minus `auto`/`inherit`). */
export const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** A role's configured model and effort; null = unset (the session keeps its own). */
export interface RoleModel {
  model: string | null;
  effort: Effort | null;
}

export const roleModelKey = (m: RoleModel): string => `${m.model ?? ""}|${m.effort ?? ""}`;

export interface Delivery {
  id: string;
  kind: DeliveryKind;
  content: string;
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

export interface Health {
  version: string;
  root: string;
  socket: string;
  board?: string;
  configError?: string;
  trackerError?: string;
}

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
