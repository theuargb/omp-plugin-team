// The team.jsonc schema (zod) and the compiled, cross-checked config the hub works with.
import { z } from "zod";
import type { Cron } from "../schedule/cron.ts";

const roleName = z.string().regex(/^[a-z][a-z0-9-]*$/, "role names are lowercase: ^[a-z][a-z0-9-]*$");
const statusId = z.string().regex(/^[a-z][a-z-]*$/, "status ids are lowercase: ^[a-z][a-z-]*$");

export const conditionSchema = z
  .object({
    /** Card `flow` equals this; `null` = the card has no flow. */
    flow: z.string().nullable().optional(),
    /** Card id prefix is one of these. */
    prefix: z.array(z.string()).optional(),
    /** The acting role filed the card (owns its prefix). */
    own: z.boolean().optional(),
    /** The card's `assignee` is the acting role. */
    assignedToMe: z.boolean().optional(),
    /** The card's `assignee` is one of these roles; `null` in the list = unassigned. */
    assignee: z.array(z.string().nullable()).min(1).optional(),
  })
  .strict();

const statusList = z.union([z.array(statusId).min(1), z.literal("*")]);

export const configSchema = z
  .object({
    $schema: z.string().optional(),
    version: z.literal(1),
    tracker: z.object({ kind: z.literal("fs"), dir: z.string().min(1) }).strict(),
    stateDir: z.string().optional(),
    handbook: z.string().min(1).optional(),
    roles: z.record(
      roleName,
      z
        .object({
          tag: z.string().regex(/^[A-Z][A-Z0-9]*$/, "tags are uppercase: ^[A-Z][A-Z0-9]*$"),
          emoji: z.string().min(1),
          prompt: z.string().optional(),
          maxInstances: z.number().int().min(1).max(9).optional(),
          description: z.string().optional(),
        })
        .strict(),
    ),
    prefixes: z.record(z.string().regex(/^[A-Z]+$/, "prefixes are uppercase letters"), roleName),
    statuses: z.array(z.object({ id: statusId, description: z.string().optional() }).strict()).min(1),
    transitions: z.array(
      z.object({ by: z.array(roleName).min(1), from: statusList, to: statusList, when: conditionSchema.optional() }).strict(),
    ),
    create: z.array(z.object({ by: z.array(roleName).min(1), status: z.array(statusId).min(1), when: conditionSchema.optional() }).strict()),
    nextOwner: z.array(
      z
        .object({
          status: z.union([statusId, z.array(statusId).min(1)]),
          when: conditionSchema.optional(),
          role: z.union([roleName, z.literal("$assignee"), z.literal("$filer")]),
          delivery: z.enum(["wake", "queue"]).optional(),
        })
        .strict(),
    ),
    assigners: z.array(roleName).optional(),
    verbs: z
      .record(
        z.string().regex(/^[A-Z][A-Z-]*$/, "verbs are uppercase: ^[A-Z][A-Z-]*$"),
        z
          .object({
            to: z.array(roleName).optional(),
            from: z.array(roleName).optional(),
            args: z.string().optional(),
            description: z.string().optional(),
          })
          .strict(),
      )
      .optional(),
    /** Named locks bash commands run under (policy `lock`). */
    resources: z
      .record(
        z.string().regex(/^[a-z][a-z0-9:-]*$/, "resource names: ^[a-z][a-z0-9:-]*$"),
        z
          .object({
            /** Commands that may hold it at once. Default 1. */
            capacity: z.number().int().min(1).max(16).optional(),
            /** `machine`: shared by every team on this PC (default); `root`: this team only. */
            scope: z.enum(["machine", "root"]).optional(),
            description: z.string().optional(),
          })
          .strict(),
      )
      .optional(),
    /** Bash command rules; per command segment the first matching rule applies. */
    policy: z
      .array(
        z
          .object({
            /** JS regex source tested against one normalized command segment. */
            match: z.string().min(1),
            /** Regex; the rule is skipped when it matches the segment. */
            unless: z.string().min(1).optional(),
            /** Roles that may run it ("owner" allowed); absent = everyone; [] = nobody. */
            allow: z.array(roleName).optional(),
            /** Subagents may not run it. */
            mainOnly: z.boolean().optional(),
            /** Resource the command runs under. */
            lock: z.string().optional(),
            /** Human text for the contract. */
            description: z.string().optional(),
            /** Block message. */
            reason: z.string().optional(),
          })
          .strict(),
      )
      .optional(),
    /** Sessions bound to no role (the owner's): `allow` = never blocked (locks still apply); `enforce` = rules apply as role "owner". */
    ownerPolicy: z.enum(["allow", "enforce"]).optional(),
    /** Run logs shown on the board's Reports tab. */
    reports: z
      .record(
        z.string().regex(/^[a-z][a-z0-9-]*$/, "report ids: ^[a-z][a-z0-9-]*$"),
        z.object({ title: z.string().min(1), kind: z.literal("allure-history"), file: z.string().min(1) }).strict(),
      )
      .optional(),
    /** Role runs the hub starts on a cron (delivered to a live session, else run headless in the role's session). */
    schedules: z
      .record(
        z.string().regex(/^[a-z][a-z0-9-]*$/, "schedule ids: ^[a-z][a-z0-9-]*$"),
        z
          .object({
            role: roleName,
            /** Five fields, local time: minute hour day month weekday. */
            cron: z.string().min(1),
            prompt: z.string().min(1),
            /** omp --max-time of a headless run. Default "2h". */
            maxTime: z.string().regex(/^\d+[smh]?$/, "maxTime: seconds or <n>s|m|h").optional(),
            /** A fire missed while no hub ran runs once when the hub is back. Default true. */
            catchUp: z.boolean().optional(),
            enabled: z.boolean().optional(),
          })
          .strict(),
      )
      .optional(),
    /** How the owner is told about pings, failed scheduled runs and stuck sessions. */
    notify: z
      .object({
        /** notify-send desktop notifications. Default true. */
        desktop: z.boolean().optional(),
        /** Shell command run per notice with OMP_TEAM_NOTICE_KIND / _TITLE / _TEXT in its env. */
        command: z.string().min(1).optional(),
        /** Notify when a role session stays busy this long. Absent = off. */
        stuckMinutes: z.number().int().min(1).optional(),
      })
      .strict()
      .optional(),
    board: z
      .object({
        /** 127.0.0.1 port of the board; 0 = any free port. Default 7420 (falls back to any free port). */
        port: z.number().int().min(0).max(65535).optional(),
        /** tmux session the board's Start buttons open role sessions in. Default "team". */
        tmuxSession: z.string().regex(/^[\w.-]+$/, "tmux session names: ^[\\w.-]+$").optional(),
        columns: z
          .array(
            z
              .object({
                id: z.string().min(1),
                label: z.string().min(1),
                /** Statuses placed in this column; an object entry places the status only when `when` matches. */
                statuses: z.array(z.union([statusId, z.object({ status: statusId, when: conditionSchema }).strict()])).min(1),
                /** Status a drop writes: the first entry whose `when` matches; default: the first matching `statuses` entry. */
                drop: z.array(z.object({ status: statusId, when: conditionSchema.optional() }).strict()).optional(),
              })
              .strict(),
          )
          .optional(),
      })
      .strict()
      .optional(),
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
  maxTime: string;
  catchUp: boolean;
  enabled: boolean;
}

export interface NotifyDef {
  desktop: boolean;
  command?: string;
  stuckMinutes?: number;
}

export interface ReportDef {
  title: string;
  kind: "allure-history";
  file: string;
}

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
  boardPort: number;
  tmuxSession: string;
  resources: Map<string, ResourceDef>;
  policy: PolicyRule[];
  ownerPolicy: "allow" | "enforce";
  reports: Map<string, ReportDef>;
  schedules: Map<string, ScheduleDef>;
  notify: NotifyDef;
  instanceLimit(role: RoleName): number;
}
