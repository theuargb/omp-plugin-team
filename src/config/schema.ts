// The team.jsonc schema (zod) and the compiled, cross-checked config the hub works with.
import { z } from "zod";
import { EFFORTS, type Effort } from "../shared/protocol.ts";
import type { Cron } from "../schedule/cron.ts";

const roleName = z.string().regex(/^[a-z][a-z0-9-]*$/, "role names are lowercase: ^[a-z][a-z0-9-]*$");
const statusId = z.string().regex(/^[a-z][a-z-]*$/, "status ids are lowercase: ^[a-z][a-z-]*$");

export const conditionSchema = z
  .object({
    flow: z.string().nullable().optional().describe("Card `flow` equals this; null = the card has no flow."),
    prefix: z.array(z.string()).optional().describe("Card id prefix is one of these."),
    own: z.boolean().optional().describe("The acting role filed the card (owns its prefix)."),
    assignedToMe: z.boolean().optional().describe("The card's `assignee` is the acting role."),
    assignee: z.array(z.string().nullable()).min(1).optional().describe("The card's `assignee` is one of these roles; null in the list = unassigned."),
  })
  .strict()
  .describe("Every key must hold.");

const statusList = z.union([z.array(statusId).min(1), z.literal("*")]);

const duration = z.string().regex(/^\d+[smh]$/, "durations: <n>s|m|h");
const envName = z.string().regex(/^[a-z][a-z0-9-]*$/, "environment, service and task names: ^[a-z][a-z0-9-]*$");

const serviceSchema = z
  .object({
    description: z.string().optional(),
    start: z.string().min(1).describe("Shell command; must stay in the foreground (the service lives while it runs), unless `detached`."),
    ready: z.string().min(1).optional().describe("Readiness probe; exit 0 = ready. Absent: ready once started."),
    readyTimeout: duration.optional().describe('"<n>s|m|h". Default "10m".'),
    stop: z.string().min(1).optional().describe("Runs before the process group gets SIGTERM (then SIGKILL after 30 s)."),
    detached: z.boolean().optional().describe("`start` daemonizes and exits 0 (e.g. `docker compose up -d`); needs `check` and `stop`."),
    check: z.string().min(1).optional().describe("Liveness probe of a detached service, run every 30 s; non-zero = unexpected exit."),
    dependsOn: z.array(envName).optional().describe("Service names; started first, stopped last."),
    startLock: z.string().optional().describe("Resource an operation that starts the service takes before it stops anything, and holds until it ends."),
  })
  .strict();

const taskSchema = z
  .object({
    description: z.string().optional(),
    command: z.string().min(1).describe("Shell command."),
    dependsOn: z.array(envName).optional().describe("Task names, run first; the first failure stops the run."),
    services: z
      .enum(["keep", "stop", "restart", "start"])
      .optional()
      .describe(
        "What happens to the copy's services: keep (default), stop before, stop before and start after success, or start = make the copy serve the requester's checkout first (switching it when it serves another), then keep them.",
      ),
    lock: z.string().optional().describe("Resource held while the command runs."),
    timeout: duration.optional().describe('"<n>s|m|h". Default "1h".'),
  })
  .strict();

const envSchema = z
  .object({
    description: z.string().optional().describe("Shown in the contract, board and results."),
    url: z.string().optional().describe("Shown in the contract, board and results; `${slot}`, `${port:N}` … expand."),
    copies: z
      .enum(["shared", "per-worktree"])
      .optional()
      .describe("shared: one copy serving any checkout; per-worktree: one copy per worktree slot plus `@main`. Default shared."),
    cwd: z.string().optional().describe('Checkout-relative working directory of every command. Default ".".'),
    env: z.record(z.string(), z.string()).optional().describe("NAME → value (templated) added to every command."),
    services: z.record(envName, serviceSchema).describe("Service name → service; at least one."),
    tasks: z.record(envName, taskSchema).optional().describe("Task name → task."),
    access: z
      .record(z.string().regex(/^(start|stop|restart|hold|run|run:[a-z][a-z0-9-]*)$/, "access keys: start|stop|restart|hold|run|run:<task>"), z.array(roleName))
      .optional()
      .describe("Roles allowed per action (start, stop, restart, hold, run, run:<task>); absent key = everyone. The owner may always act."),
    holdMinutes: z.number().int().min(1).max(1440).optional().describe("A hold lapses after this. Default 240."),
    turnMinutes: z
      .number()
      .int()
      .min(1)
      .max(240)
      .optional()
      .describe("Whoever a start, restart or task was for keeps the copy this long once it is ready. Absent: no turns."),
  })
  .strict();

export const configSchema = z
  .object({
    $schema: z.string().optional().describe("JSON Schema for editor completion."),
    version: z.literal(1),
    tracker: z
      .object({ kind: z.literal("fs"), dir: z.string().min(1).describe("Card folder: one JSON file per card at <dir>/<status>/<id>.json.") })
      .strict()
      .describe("Where cards live."),
    stateDir: z.string().optional().describe('Hub state (inbox, acks, router snapshot, roster, schedule state, run logs, log, pid). Default ".team".'),
    handbook: z
      .string()
      .min(1)
      .optional()
      .describe("Root-relative markdown file every role's contract includes after its own prompt: the team's shared process."),
    roles: z
      .record(
        roleName,
        z
          .object({
            tag: z.string().regex(/^[A-Z][A-Z0-9]*$/, "tags are uppercase: ^[A-Z][A-Z0-9]*$").describe("Uppercase tag the role signs with."),
            emoji: z.string().min(1),
            prompt: z.string().optional().describe("Root-relative markdown file: the role's own prompt."),
            maxInstances: z.number().int().min(1).max(9).optional().describe("Sessions of the role that may run at once. Default 1."),
            description: z.string().optional(),
            worktree: z.boolean().optional().describe("Each instance works in its own persistent git worktree (`worktrees`)."),
            model: z
              .string()
              .regex(/^(@[\w.-]+|[^\s/@]+\/\S+)$/, "model: an omp model role (@slow) or <provider>/<id> as listed by omp models")
              .optional()
              .describe(
                "What every session of the role runs on: an omp model role (`@slow`, `@default`, a custom role), which brings that role's model, effort and retry fallbacks; or a fixed `provider/id` as `omp models` lists it.",
              ),
            effort: z.enum(EFFORTS).optional().describe("Thinking level every session of the role runs at."),
            whenStopped: z
              .enum(["start", "queue"])
              .optional()
              .describe(
                'A wake, message or ping for the role with no live session to take it: "start" opens one in tmux like the board\'s Start; "queue" (default) keeps it in the inbox until a session starts.',
              ),
            seed: z
              .object({
                prompt: z.string().min(1).describe("Root-relative markdown file: what the model is asked to do with the files."),
                files: z.array(z.string().min(1)).min(1).describe("Root-relative files the seed reads (the project's overview)."),
              })
              .strict()
              .optional()
              .describe(
                "Turns on one context per card: the hub hands the role its cards one by one, and each new context forks a small saved session in which the role's model has read these files. Rebuilt when the model, the prompt or a file changes.",
              ),
            cards: z.number().int().min(1).max(5).optional().describe("Cards one context may work (needs `seed`). Default 1."),
          })
          .strict(),
      )
      .describe('Role name → role; "owner" is reserved for the human.'),
    prefixes: z.record(z.string().regex(/^[A-Z]+$/, "prefixes are uppercase letters"), roleName).describe("Card id prefix → the role that files such cards."),
    statuses: z.array(z.object({ id: statusId, description: z.string().optional() }).strict()).min(1).describe("Card statuses, in order."),
    transitions: z
      .array(
        z
          .object({
            by: z.array(roleName).min(1),
            from: statusList.describe('Statuses, or "*" = any.'),
            to: statusList.describe('Statuses, or "*" = any.'),
            when: conditionSchema.optional(),
          })
          .strict(),
      )
      .describe("Who may move cards from which status to which."),
    create: z
      .array(z.object({ by: z.array(roleName).min(1), status: z.array(statusId).min(1), when: conditionSchema.optional() }).strict())
      .describe("Who may file new cards, in which status."),
    nextOwner: z
      .array(
        z
          .object({
            status: z.union([statusId, z.array(statusId).min(1)]),
            when: conditionSchema.optional(),
            role: z
              .union([roleName, z.literal("$assignee"), z.literal("$filer")])
              .describe("$assignee: the card's assignee; $filer: the role owning the card's prefix."),
            delivery: z.enum(["wake", "queue"]).optional().describe('"wake" starts a turn (default); "queue" waits for the role\'s next run.'),
          })
          .strict(),
      )
      .describe("Which role acts next on a card; the first matching rule wins."),
    assigners: z.array(roleName).optional().describe("Roles that may set or clear `assignee` on any card (the filer and the owner always may)."),
    dependsOn: z
      .object({ clearedAt: z.array(statusId).min(1).describe("Statuses in which a card no longer holds back the cards depending on it.") })
      .strict()
      .optional()
      .describe("Cards list prerequisites in a `dependsOn` field (card ids); a card waits, unannounced, until each reaches `clearedAt`, then its next role is woken."),
    checklist: z
      .object({
        doing: statusId.describe("The status a card is built in; entering it needs a ticked, unfinished item."),
        waits: z
          .array(statusId)
          .min(1)
          .describe("Statuses a card is taken from, in pick-up order; there, a card whose checklist has nothing left to build waits for the owner."),
        done: z.array(statusId).min(1).describe("Statuses a role may enter only with every ticked item done."),
        proposals: z.array(roleName).describe("Roles whose items wait for the owner's tick from the start."),
        reviewers: z.array(roleName).describe("Roles whose items are ticked at once."),
        frozen: z.array(z.string().min(1)).describe("Card fields only the owner edits once the card was started."),
      })
      .strict()
      .optional()
      .describe("Card checklists: each item is ticked to implement and ticked done; items added after the start wait for the owner's tick."),
    verbs: z
      .record(
        z.string().regex(/^[A-Z][A-Z-]*$/, "verbs are uppercase: ^[A-Z][A-Z-]*$"),
        z
          .object({
            to: z.array(roleName).optional().describe("Roles it may be sent to; absent = any."),
            from: z.array(roleName).optional().describe("Roles that may send it; absent = any."),
            args: z.string().optional(),
            description: z.string().optional(),
          })
          .strict(),
      )
      .optional()
      .describe("Typed message verbs for team_send."),
    resources: z
      .record(
        z.string().regex(/^[a-z][a-z0-9:-]*$/, "resource names: ^[a-z][a-z0-9:-]*$"),
        z
          .object({
            capacity: z.number().int().min(1).max(16).optional().describe("Commands that may hold it at once. Default 1."),
            scope: z.enum(["machine", "root"]).optional().describe("machine: shared by every team on this PC (default); root: this team only."),
            description: z.string().optional(),
          })
          .strict(),
      )
      .optional()
      .describe("Named locks bash commands run under (policy `lock`)."),
    policy: z
      .array(
        z
          .object({
            match: z.string().min(1).describe("JS regex source tested against one normalized command segment."),
            unless: z.string().min(1).optional().describe("Regex; the rule is skipped when it matches the segment."),
            allow: z.array(roleName).optional().describe('Roles that may run it ("owner" allowed); absent = everyone; [] = nobody.'),
            mainOnly: z.boolean().optional().describe("Subagents may not run it."),
            lock: z.string().optional().describe("Resource the command runs under."),
            description: z.string().optional().describe("Human text for the contract."),
            reason: z.string().optional().describe("Block message."),
          })
          .strict(),
      )
      .optional()
      .describe("Bash command rules; per command segment the first matching rule applies."),
    ownerPolicy: z
      .enum(["allow", "enforce"])
      .optional()
      .describe('Sessions bound to no role (the owner\'s): "allow" = never blocked (locks still apply); "enforce" = rules apply as role "owner".'),
    worktrees: z
      .object({
        dir: z.string().min(1).optional().describe("Default `../<root name>-worktrees`, relative to the root."),
        base: z.string().min(1).optional().describe("Branch new `team/<slot>` branches start from. Default: the main checkout's current branch."),
        setup: z.string().min(1).optional().describe("Shell command run in a worktree after creation and whenever `setupWhen` files change."),
        setupWhen: z.array(z.string().min(1)).optional().describe("Worktree-relative files; `setup` re-runs when they or `setup` change."),
        setupLock: z.string().optional().describe("Resource held while the first `setup` of a worktree runs; re-runs do not queue for it."),
      })
      .strict()
      .optional()
      .describe("Per-role git worktrees (roles with `worktree: true`)."),
    environments: z.record(envName, envSchema).optional().describe("Services and tasks the hub runs for the team (dev stands, stacks, clusters)."),
    reports: z
      .record(
        z.string().regex(/^[a-z][a-z0-9-]*$/, "report ids: ^[a-z][a-z0-9-]*$"),
        z.discriminatedUnion("kind", [
          z
            .object({ title: z.string().min(1), kind: z.literal("allure-history"), file: z.string().min(1) })
            .strict()
            .describe("JSONL Allure run log: counts and failing tests per run."),
          z
            .object({ title: z.string().min(1), kind: z.literal("files"), dir: z.string().min(1), glob: z.string().min(1).optional() })
            .strict()
            .describe("A folder of report files (markdown, logs, JSON, images), newest first; `glob` narrows it (default every file)."),
        ]),
      )
      .optional()
      .describe("Run logs shown on the board's Reports tab."),
    schedules: z
      .record(
        z.string().regex(/^[a-z][a-z0-9-]*$/, "schedule ids: ^[a-z][a-z0-9-]*$"),
        z
          .object({
            role: roleName,
            cron: z.string().min(1).describe("Five fields, local time: minute hour day month weekday."),
            prompt: z.string().min(1),
            whenStopped: z
              .enum(["start", "skip"])
              .optional()
              .describe('No live session of the role at fire time: "start" opens one (needs tmux) and hands it the run, "skip" records a skipped run. Default "start".'),
            catchUp: z.boolean().optional().describe("A fire missed while no hub ran runs once when the hub is back. Default true."),
            enabled: z.boolean().optional(),
          })
          .strict(),
      )
      .optional()
      .describe("Role runs the hub starts on a cron: a wake-up envelope in the role's session (started when stopped, per whenStopped)."),
    notify: z
      .object({
        desktop: z.boolean().optional().describe("notify-send desktop notifications. Default true."),
        command: z.string().min(1).optional().describe("Shell command run per notice with OMP_TEAM_NOTICE_KIND / _TITLE / _TEXT in its env."),
        stuckMinutes: z.number().int().min(1).optional().describe("Notify when a role session stays busy this long. Absent = off."),
      })
      .strict()
      .optional()
      .describe("How the owner is told about pings, failed scheduled runs and stuck sessions."),
    board: z
      .object({
        tmuxSession: z
          .string()
          .regex(/^[\w.-]+$/, "tmux session names: ^[\\w.-]+$")
          .optional()
          .describe('tmux session the board\'s Start buttons open role sessions in. Default "team".'),
        columns: z
          .array(
            z
              .object({
                id: z.string().min(1),
                label: z.string().min(1),
                statuses: z
                  .array(z.union([statusId, z.object({ status: statusId, when: conditionSchema }).strict()]))
                  .min(1)
                  .describe("Statuses placed in this column; an object entry places the status only when `when` matches."),
                drop: z
                  .array(z.object({ status: statusId, when: conditionSchema.optional() }).strict())
                  .optional()
                  .describe("Status a drop writes: the first entry whose `when` matches; default: the first matching `statuses` entry."),
              })
              .strict(),
          )
          .optional(),
      })
      .strict()
      .optional()
      .describe("The owner's board."),
  })
  .strict();

export type RawConfig = z.infer<typeof configSchema>;
export type Condition = z.infer<typeof conditionSchema>;
export type RoleName = string;
export type StatusId = string;

export interface RoleDef {
  name: RoleName;
  tag: string;
  emoji: string;
  prompt?: string;
  maxInstances: number;
  description?: string;
  worktree: boolean;
  model?: string;
  effort?: Effort;
  /** "start": a wake, message or ping with no live session to take it starts one. */
  whenStopped: "start" | "queue";
  /** One context per card, each forked from the role's seed session. */
  seed?: { prompt: string; files: string[] };
  /** Cards one context may work (seeded roles). */
  cards: number;
}

export interface ServiceDef {
  name: string;
  description?: string;
  start: string;
  ready?: string;
  readyTimeoutMs: number;
  stop?: string;
  detached: boolean;
  check?: string;
  dependsOn: string[];
  startLock?: string;
}

export interface TaskDef {
  name: string;
  description?: string;
  command: string;
  dependsOn: string[];
  services: "keep" | "stop" | "restart" | "start";
  lock?: string;
  timeoutMs: number;
}

export interface EnvDef {
  id: string;
  description?: string;
  url?: string;
  copies: "shared" | "per-worktree";
  cwd: string;
  env: Record<string, string>;
  services: Map<string, ServiceDef>;
  /** Services in start order (dependencies first). */
  serviceOrder: string[];
  tasks: Map<string, TaskDef>;
  /** Action key (start, stop, restart, hold, run, run:<task>) → roles allowed; absent = everyone. */
  access: Map<string, Set<string>>;
  holdMs: number;
  /** How long a finished op's requesters keep the copy; absent = no turns. */
  turnMs?: number;
}

export interface WorktreesDef {
  dir?: string;
  base?: string;
  setup?: string;
  setupWhen: string[];
  setupLock?: string;
}

export interface Column {
  id: string;
  label: string;
  statuses: { status: StatusId; when?: Condition }[];
  drop?: { status: StatusId; when?: Condition }[];
}

export interface ResourceDef {
  capacity: number;
  scope: "machine" | "root";
  description?: string;
}

export interface PolicyRule {
  index: number;
  match: RegExp;
  unless?: RegExp;
  allow?: Set<string>;
  mainOnly: boolean;
  lock?: string;
  description: string;
  reason?: string;
}

export interface ScheduleDef {
  id: string;
  role: RoleName;
  cron: Cron;
  cronText: string;
  prompt: string;
  whenStopped: "start" | "skip";
  catchUp: boolean;
  enabled: boolean;
}

export interface NotifyDef {
  desktop: boolean;
  command?: string;
  stuckMinutes?: number;
}

export type ReportDef =
  | { title: string; kind: "allure-history"; file: string }
  | { title: string; kind: "files"; dir: string; glob?: string };

export interface CompiledConfig {
  raw: RawConfig;
  trackerDir: string;
  stateDir?: string;
  /** Root-relative markdown file every role's contract includes after its own prompt. */
  handbook?: string;
  roles: Map<RoleName, RoleDef>;
  statuses: StatusId[];
  statusSet: Set<StatusId>;
  statusDescription: Map<StatusId, string | undefined>;
  roleOfPrefix: Map<string, RoleName>;
  prefixesOfRole: Map<RoleName, string[]>;
  assigners: Set<RoleName>;
  columns: Column[];
  tmuxSession: string;
  resources: Map<string, ResourceDef>;
  policy: PolicyRule[];
  ownerPolicy: "allow" | "enforce";
  reports: Map<string, ReportDef>;
  schedules: Map<string, ScheduleDef>;
  notify: NotifyDef;
  environments: Map<string, EnvDef>;
  worktrees: WorktreesDef;
  instanceLimit(role: RoleName): number;
}
