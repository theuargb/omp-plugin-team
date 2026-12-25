// The hub of one project (team root); the machine hub (daemon.ts) holds one per project it serves. Owns the config
// (hot-reloaded), the tracker, live sessions, the durable inbox and the wake router. Every card change goes through
// the workflow engine with the actor taken from the session key.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyEdits, findNodeAtLocation, modify, parseTree } from "jsonc-parser";
import { ConfigError, loadConfig, OWNER, parseConfig } from "../config/load.ts";
import type { CompiledConfig } from "../config/schema.ts";
import { labelOf, renderContract, titlePrefix } from "../contract/render.ts";
import { Environments } from "../env/manager.ts";
import type { EnvActionResponse, EnvActor, EnvRequest, EnvView } from "../env/types.ts";
import { prepareWorktree, worktreeSlot } from "../worktree/worktree.ts";
import { configPath, hubFiles, stateDir } from "../shared/paths.ts";
import { Mutex } from "../shared/mutex.ts";
import { isoNow } from "../shared/time.ts";
import { type LockState, readLocks, specsFor } from "../locks/locks.ts";
import { decide, isLockWrapped, lockCommand } from "../policy/policy.ts";
import { Scheduler, type ScheduleView } from "../schedule/scheduler.ts";
import type {
  AskReply,
  BoardAsk,
  Health,
  LaunchPlan,
  PolicyCheckRequest,
  PolicyCheckResponse,
  PollResponse,
  DeliveryKind,
  RegisterRequest,
  RegisterResponse,
  RoleModel,
  RosterView,
  SendResponse,
  SessionControl,
  SessionProblem,
  WhoResponse,
} from "../shared/protocol.ts";
import { launchModelArgs, launchSessionArgs, modelRoleOf, roleModelKey } from "../shared/protocol.ts";
import { createFsTracker } from "../tracker/fs.ts";
import { type Tracker, TrackerError } from "../tracker/types.ts";
import { buildActivity, type ActivityItem } from "../shared/activity.ts";
import { describeCondition, matches } from "../workflow/conditions.ts";
import {
  type ChecklistChange,
  type CreateInput,
  nextOwner,
  checkDependsOn,
  parseRecipient,
  planChecklist,
  planComment,
  planCreate,
  planMove,
  planUpdate,
  resolvePrefix,
  toDecide,
  waitsFor,
} from "../workflow/engine.ts";
import { type Actor, type Card, WorkflowError } from "../workflow/types.ts";
import { PendingAsk, unavailable } from "./asks.ts";
import { ChatFeed, ChatLog, locateSession } from "./chat.ts";
import { HttpError } from "./errors.ts";
import { type CardEvent, EventLog } from "./events.ts";
import { Inbox, type InboxItem, readLines } from "./inbox.ts";
import { type Notice, type NoticeKind, Notifier } from "./notify.ts";
import { leaseHeld, listModelRoles, type ModelRoleOption, ompPath, tmuxPath } from "./omp.ts";
import { Paused } from "./paused.ts";
import { listPrompts, savePrompt } from "./prompts.ts";
import { deleteRun, listReportFiles, readReportFile, type ReportFile, readRuns, type RunCard } from "./reports.ts";
import { Roster } from "./roster.ts";
import { cardLine, Router, stateKey } from "./router.ts";
import { type SeedRunner, Seeds } from "./seeds.ts";
import { pidAlive, type Session, Sessions } from "./sessions.ts";

export const OWNER_ACTOR: Actor = { role: OWNER, instance: 0 };
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CLI_PATH = fileURLToPath(new URL("../cli.ts", import.meta.url));
/** How long a launched session may take to register before its slot counts as free again. */
const STARTING_MS = 120_000;
/** A session idle this long on a card it was handed gets the next one; the card is free for other instances. */
const HANDED_IDLE_MS = 30 * 60_000;
/** After a hub start: how long live sessions get to reconnect before a card opens another one. */
const RECONNECT_MS = 15_000;

const stateKeyOf = (c: Card) => `${c.id} ${stateKey(c)}`;
/** What a played session gets: the first line of its next turn. */
const CONTINUE = "[team] The owner resumed you. Continue where you stopped; if nothing was in progress, end the turn.";

/** A start in flight: from the request until its session registers, or STARTING_MS after tmux opened omp. */
interface StartMark {
  since: number;
  /** When tmux opened omp; unset while the worktree is being prepared. */
  launchedAt?: number;
  step: "warming up" | "preparing worktree" | "setting up worktree" | "opening omp";
  /** The lock the worktree setup is queued for. */
  waitingFor?: string;
}
const startExpired = (m: StartMark) => m.launchedAt !== undefined && Date.now() - m.launchedAt >= STARTING_MS;

/** A card as the board shows it: placed in a column, with its next owner and where each column drop would move it. */
export interface BoardCard extends Card {
  next: string | null;
  column: string | null;
  /** Column id → status a drop there writes (null: the card cannot be dropped there). */
  drops: Record<string, string | null>;
  /** The last comment pings the owner. */
  ownerPing: boolean;
  /** The checklist waits for the owner: nothing is ticked to build, or new items need his decision. */
  ownerWaits: boolean;
  /** Unfinished `dependsOn` cards, and `owner` while he has nothing ticked: `next` acts only once they clear. */
  blockedBy: string[];
}

/** What `GET /api/board` returns: everything the board's Cards and Team tabs show. */
export interface BoardData {
  asks: BoardAsk[];
  root: string;
  trackerDir: string;
  trackerError?: string;
  configError?: string;
  /** `active`: some status of the column has a nextOwner rule (cards there wait on someone). */
  columns: { id: string; label: string; active: boolean }[];
  statuses: string[];
  /** The team keeps card checklists. */
  checklists: boolean;
  roles: { name: string; tag: string; emoji: string; maxInstances: number; model: string | null; effort: string | null; whenStopped: "start" | "queue" }[];
  /** Card id prefix → owning role. */
  prefixes: Record<string, string>;
  cards: BoardCard[];
  who: WhoResponse;
  /** Undelivered inbox items, `to` as a role label. */
  inbox: (Omit<InboxItem, "to"> & { to: string })[];
  locks: LockState[];
  reports: { id: string; title: string; kind: "allure-history" | "files" }[];
  tmux: boolean;
  tmuxSession: string;
  roster: RosterView[];
  schedules: ScheduleView[];
  notices: Notice[];
  environments: EnvView[];
  /** The status graph: statuses and the transitions between them ("*" expanded). */
  workflow: {
    statuses: { id: string; description?: string }[];
    transitions: { by: string[]; from: string[]; to: string[]; when?: string }[];
  };
  /** One slot per role instance, in config role order. */
  crew: CrewSlot[];
  /** Recent inbox items (messages, wake-ups, pings), newest first. */
  messages: MessageView[];
  /** Recent card creates and moves, newest first. */
  moves: CardEvent[];
}

export interface CrewSlot {
  label: string;
  role: string;
  instance: number;
  branch?: string;
  /** The newest card event this slot made. */
  lastEvent?: CardEvent;
  /** The card the slot is on: the one it last acted on, while that card waits on its role or it made the last change. */
  focus?: string;
  /** A start in flight. */
  starting?: { since: string; detail: string };
  /** Since when the owner has it paused. */
  paused?: string;
}

export interface MessageView {
  id: string;
  at: string;
  /** Sender label, or `cards` / `schedule` / `env` / `hub` for hub-made items. */
  from: string;
  to: string;
  kind: DeliveryKind;
  card?: string;
  /** The first line, without the `[team] a → b: ` header, at most 160 chars. */
  text: string;
  takenBy?: string;
  takenAt?: string;
}

/** The card a crew slot is on (see CrewSlot.focus). */
export function focusOf(slot: { label: string; role: string }, cards: { id: string; next: string | null }[], events: EventLog): string | undefined {
  const last = events.lastBy(slot.label);
  const card = last && cards.find((c) => c.id === last.id);
  if (!card) return undefined;
  if (card.next !== null && card.next !== slot.role) return undefined;
  return events.history(card.id)[0]?.actor === slot.label || card.next === slot.role ? card.id : undefined;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

function messageText(content: string): string {
  return (content.split("\n", 1)[0] ?? "").replace(/^\[team\] [^:]+: /, "").slice(0, 160);
}

export interface HubOptions {
  /** Finds the omp session file of a session id (tests). */
  locateSession?: (sessionId: string) => Promise<string | undefined>;
  /** Write inbox/acks/router state under the state dir (off in some tests). Default true. */
  persist?: boolean;
  isAlive?: (pid: number) => boolean;
  /** Ends a session that ignored a stop request. Default SIGTERM. */
  kill?: (pid: number) => void;
  /** How long a stopping session gets to exit on its own. Default 10 s. */
  stopGraceMs?: number;
  version?: string;
  /** The project's team.jsonc. Default `configPath(root)`. */
  configFile?: string;
  /** How long after its start the hub opens no session for a waiting card. Default 15 s. */
  reconnectMs?: number;
  /** Builds a role's seed session. Default: a print-mode omp run. */
  runSeed?: SeedRunner;
}

export interface MoveInput {
  id: string;
  to: string;
  note: string;
  assignee?: string | null;
  expectAt?: string;
}

export class Hub {
  /** Last good config; undefined only when the hub started with a broken file. */
  config?: CompiledConfig;
  configError?: string;
  trackerError?: string;
  private trackerOrUndefined?: Tracker;
  readonly sessions: Sessions;
  readonly inbox: Inbox;
  readonly router: Router;
  readonly events: EventLog;
  readonly roster: Roster;
  readonly scheduler: Scheduler;
  readonly notifier: Notifier;
  readonly envs: Environments;
  readonly chat: ChatFeed;
  readonly paused: Paused;
  private readonly chatLog: ChatLog;
  readonly mutex = new Mutex();
  readonly version: string;
  readonly configFile: string;
  boardUrl?: string;
  socket?: string;
  private configMtime = 0;
  private lastScan = "";
  private dirty = true;
  private listeners = new Set<() => void>();
  /** State key of each card as the hub last wrote it; a different key seen by the router is an external change. */
  private lastWrite = new Map<string, string>();
  private lastLocks = "";
  private modelRoleCache?: { at: number; roles: ModelRoleOption[] };
  private readonly isAlive: (pid: number) => boolean;
  private readonly kill: (pid: number) => void;
  private readonly stopGraceMs: number;
  /** `role#instance` → its start in flight; cleared when the slot registers or the start fails, ignored once expired. */
  private readonly starting = new Map<string, StartMark>();
  /** `role#instance` → when a start on wake failed; no retry on wake before STARTING_MS. */
  private readonly wakeFailed = new Map<string, number>();
  /** `role#instance` → pid of an omp that unregistered but has not exited: it still holds the session's lease. */
  private readonly exiting = new Map<string, number>();
  /** Seeded role → state keys of the cards that waited when its session was stopped or quit: they open none, newer ones do. */
  private readonly stoppedWith = new Map<string, Set<string>>();
  private readonly startsFrom: number;
  private readonly seeds: Seeds;
  /** The cards as the last route saw them. */
  private cards?: Card[];
  /** `role#instance` → the card handOut last gave it and the state it was in, while that card still waits on the role. */
  private readonly handed = new Map<string, { id: string; state: string }>();

  constructor(
    readonly root: string,
    options: HubOptions = {},
  ) {
    this.version = options.version ?? "0.0.0";
    this.configFile = options.configFile ?? configPath(root);
    this.isAlive = options.isAlive ?? pidAlive;
    this.kill = options.kill ?? ((pid) => process.kill(pid, "SIGTERM"));
    this.stopGraceMs = options.stopGraceMs ?? 10_000;
    this.startsFrom = Date.now() + (options.reconnectMs ?? RECONNECT_MS);
    this.reloadConfig(true);
    const state = stateDir(root, this.config?.stateDir);
    const files = hubFiles(state);
    this.seeds = new Seeds(root, state, options.runSeed);
    const persist = options.persist ?? true;
    this.sessions = new Sessions(() => this.requireConfig(), options.isAlive);
    this.paused = new Paused(persist ? files.paused : undefined);
    this.inbox = new Inbox(
      this.sessions,
      persist ? { inbox: files.inbox, acks: files.acks } : undefined,
      (item) => this.startOnWake(item),
      (slot) => this.paused.has(slot),
    );
    this.router = new Router(persist ? files.router : undefined);
    this.events = new EventLog(persist ? files.events : undefined);
    this.roster = new Roster(persist ? files.roster : undefined);
    this.chatLog = new ChatLog(persist ? files.chat : undefined, () =>
      readLines<InboxItem>(files.inbox)
        .filter((item) => item.kind === "message")
        .map((item) => ({ item, to: this.config ? labelOf(this.config, item.to.role, item.to.instance) : item.to.role })),
    );
    this.chat = new ChatFeed(
      root,
      this.chatLog,
      () => {
        const config = this.requireConfig();
        return this.roster
          .history()
          .filter((s) => config.roles.has(s.role))
          .map((s) => ({ label: labelOf(config, s.role, s.instance), sessionId: s.sessionId, cwd: s.cwd ?? root, from: s.cards && Date.parse(s.at) }));
      },
      options.locateSession ?? locateSession,
    );
    this.notifier = new Notifier(root, () => this.config);
    this.scheduler = new Scheduler(
      {
        now: () => new Date(),
        liveLabels: (role) => this.sessions.ofRole(role).map((s) => labelOf(this.requireConfig(), role, s.instance)),
        isLive: (role, instance) => !!this.sessions.instance(role, instance),
        enqueue: (role, content) => {
          const item = this.inbox.enqueue({ to: { role }, kind: "wake", content, from: "schedule" });
          this.changed();
          return item.id;
        },
        start: (role) => this.startSession(role).then((r) => r.detail),
        notify: (title, text) => this.notify("schedule", title, text),
        changed: () => this.changed(),
      },
      persist ? files.schedules : undefined,
    );
    this.envs = new Environments(
      {
        root,
        config: () => this.requireConfig(),
        deliver: (to, content) => {
          this.inbox.enqueue({ to, kind: "wake", content, from: "env" });
          this.changed();
        },
        notify: (title, text) => this.notify("env", title, text),
        changed: () => this.changed(),
        isAlive: options.isAlive ?? pidAlive,
        live: (role, instance) => role === OWNER || !!this.sessions.instance(role, instance),
        checkoutPath: (label) => this.checkoutPath(label),
        now: () => new Date(),
      },
      persist ? files.env : join(tmpdir(), `omp-team-env-${process.pid}`),
    );
  }

  notify(kind: NoticeKind, title: string, text: string): void {
    this.notifier.send(kind, title, text);
    this.changed();
  }

  /** Subscribes to "something the board shows changed"; returns the unsubscribe function. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  changed(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // a closed stream; its abort handler unsubscribes
      }
    }
  }

  get tracker(): Tracker {
    if (!this.trackerOrUndefined) throw new HttpError(503, `team: config invalid: ${this.configError}`);
    return this.trackerOrUndefined;
  }

  /** Re-reads team.jsonc when it changed; a broken file keeps the last good config and sets `configError`. */
  reloadConfig(force = false): void {
    let mtime = 0;
    try {
      mtime = statSync(this.configFile).mtimeMs;
    } catch {
      // Missing file: loadConfig reports it.
    }
    if (!force && mtime === this.configMtime) return;
    this.configMtime = mtime;
    try {
      const config = loadConfig(this.root, this.configFile);
      const prev = this.config;
      this.config = config;
      this.configError = undefined;
      // Live sessions of a role whose model or effort changed end their long poll and pick it up now.
      if (prev) {
        const key = (c: CompiledConfig, role: string) => roleModelKey(modelOf(c, role));
        for (const s of this.sessions.all()) if (key(prev, s.role) !== key(config, s.role)) this.sessions.wake(s);
      }
      // The tracker validates against the config's statuses and prefixes: rebuild it on every change.
      this.trackerOrUndefined = createFsTracker(this.root, config);
      this.dirty = true;
      if (!force) this.changed();
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      const fresh = this.configError !== error.message;
      this.configError = error.message;
      if (fresh && !force) this.changed();
    }
  }

  requireConfig(): CompiledConfig {
    if (!this.config) throw new HttpError(503, `team: config invalid: ${this.configError}`);
    return this.config;
  }

  /** Periodic work: config reload, session sweep, router tick. */
  async tick(): Promise<void> {
    this.reloadConfig();
    if (this.sessions.sweep().length || this.settleStarts()) {
      this.inbox.rebalance();
      this.changed();
    }
    await this.route();
    if (this.config) {
      this.scheduler.tick(this.config);
      this.checkStuck(this.config);
      await this.envs.tick();
    }
    if (this.config?.resources.size) {
      const locks = JSON.stringify(readLocks(this.config, this.root));
      if (locks !== this.lastLocks) {
        this.lastLocks = locks;
        this.changed();
      }
    }
  }

  private checkStuck(config: CompiledConfig): void {
    const minutes = config.notify.stuckMinutes;
    if (!minutes) return;
    for (const s of this.sessions.all()) {
      if (!s.busy || s.ask || s.stuckNotified || this.paused.has(s) || s.busySince === undefined || Date.now() - s.busySince < minutes * 60_000) continue;
      s.stuckNotified = true;
      const since = new Date(s.busySince).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      this.notify("stuck", `${labelOf(config, s.role, s.instance)} busy for ${minutes} min`, `still working since ${since}; check its session`);
    }
  }

  /** Runs the router when the tracker changed (or a hub write happened). */
  route(): Promise<void> {
    return this.mutex.run(async () => {
      const config = this.config;
      if (!config) return;
      try {
        const scan = await this.tracker.scan();
        if (scan === this.lastScan && !this.dirty) {
          this.handOut(config);
          return;
        }
        const cards = await this.tracker.list();
        this.router.tick(config, cards, this.sessions, this.inbox, (card, previous) => {
          if (this.lastWrite.get(card.id) === stateKey(card)) return;
          this.events.append({
            at: card.at,
            actor: card.by ?? "?",
            op: "external",
            id: card.id,
            from: previous?.split("@")[0],
            to: card.status,
            note: card.note,
          });
        });
        this.lastScan = scan;
        this.dirty = false;
        this.trackerError = undefined;
        this.cards = cards;
        this.handOut(config);
        this.changed();
      } catch (error) {
        if (!(error instanceof TrackerError)) throw error;
        const fresh = this.trackerError !== error.message;
        this.trackerError = error.message;
        if (fresh) this.changed();
      }
    });
  }

  // ---- one context per card (roles with a seed)

  /** Cards the slot is building. */
  private held(role: string, instance: number): Card[] {
    const doing = this.config?.raw.checklist?.doing;
    return (this.cards ?? []).filter((c) => c.status === doing && c.by === role && c.actors?.[role] === instance);
  }

  /** The slot's context has worked its cards: the next launch forks the seed. */
  private contextDone(role: string, instance: number): boolean {
    if (!this.config?.roles.get(role)?.seed || !this.cards) return false;
    const entry = this.roster.get(role, instance);
    return !!entry && entry.cards?.length !== 0 && !this.handed.has(`${role}#${instance}`) && !this.held(role, instance).length;
  }

  /** The cards waiting for a seeded role, next one first. */
  private waitingFor(config: CompiledConfig, role: string): Card[] {
    const cards = this.cards ?? [];
    const byId = new Map(cards.map((c) => [c.id, c]));
    const severity = (c: Card) => Number(/\d/.exec(c.severity ?? "")?.[0] ?? 2);
    const rank = (c: Card) => config.raw.checklist?.waits.indexOf(c.status) ?? 0;
    return cards
      .filter((c) => {
        const next = nextOwner(config, c);
        return next?.role === role && next.delivery === "wake" && !waitsFor(config, c, byId).length;
      })
      .sort((a, b) => rank(a) - rank(b) || severity(a) - severity(b) || String(a.at).localeCompare(String(b.at)));
  }

  /** A stopped or quit session stays closed until a card comes that did not wait yet. */
  private keepStopped(role: string): void {
    if (this.config?.roles.get(role)?.seed) this.stoppedWith.set(role, new Set(this.waitingFor(this.config, role).map(stateKeyOf)));
  }

  /**
   * Gives every free slot of a seeded role its next card. A context that already worked another card is restarted
   * first: the new session registers unused and gets the card then.
   */
  private handOut(config: CompiledConfig): void {
    if (!this.cards) return;
    for (const def of config.roles.values()) {
      if (!def.seed) continue;
      const role = def.name;
      const slots = Array.from({ length: def.maxInstances }, (_, i) => ({ instance: i + 1, key: `${role}#${i + 1}`, live: this.sessions.instance(role, i + 1) }));
      const waiting = this.waitingFor(config, role);
      const states = new Map(waiting.map((c) => [c.id, stateKey(c)]));
      for (const { key } of slots) {
        const last = this.handed.get(key);
        if (last && states.get(last.id) !== last.state) this.handed.delete(key);
      }
      /** The live session that worked the card in the context it still has, or was handed it. */
      const keeper = (c: Card) =>
        slots.find(
          ({ instance, key, live }) =>
            live &&
            !this.paused.has(live) &&
            (this.handed.get(key)?.id === c.id ? !this.gaveUp(live) : this.roster.get(role, instance)?.cards?.includes(c.id) && this.handed.get(key) === undefined),
        );
      for (const { instance, key, live } of slots) {
        if (!live || live.busy || live.ask || live.stopAt !== undefined || this.paused.has(live) || this.held(role, instance).length) continue;
        const last = this.handed.get(key);
        if (last && !this.gaveUp(live)) continue;
        const worked = this.roster.get(role, instance)?.cards;
        const free = waiting.filter((c) => {
          if (c.id === last?.id) return false;
          const by = keeper(c);
          return !by || by.instance === instance;
        });
        const card = free.find((c) => worked?.includes(c.id)) ?? free[0];
        if (!card) continue;
        if (worked && (!worked.length || worked.includes(card.id))) {
          this.handed.set(key, { id: card.id, state: stateKey(card) });
          this.roster.addCard(role, instance, card.id);
          const content = `[cards] Your card:\n${cardLine(card)}\nRead it with team_card_get and act on it per your prompt; its checklist items marked [to implement] are approved, nothing else is in scope.`;
          this.inbox.enqueue({ to: { role, instance }, kind: "wake", content, card: card.id, from: "cards" });
          live.idleSince = Date.now();
        } else if (!this.inbox.forSession(live).length && !this.startBlocked(key)) {
          this.restartSession(role, instance).catch((error: unknown) => this.startFailed(role, instance, error, `${card.id} waits`));
        }
      }
      const present = slots.some(({ instance, key, live }) => {
        const exiting = this.exiting.get(key);
        return (live && !this.paused.has(live)) || this.isStarting(role, instance) || (exiting !== undefined && this.isAlive(exiting));
      });
      if (def.whenStopped !== "start" || present || !waiting.length || Date.now() < this.startsFrom) continue;
      const stoppedWith = this.stoppedWith.get(role);
      if (stoppedWith && waiting.every((c) => stoppedWith.has(stateKeyOf(c)))) continue;
      const open = slots.filter(({ instance, key, live }) => !live && !this.paused.has({ role, instance }) && !this.startBlocked(key));
      const slot = open.find(({ instance }) => !this.held(role, instance).length) ?? open[0];
      if (!slot) continue;
      this.startSlot(role, slot.instance, `${waiting[0]!.id} waits`);
      if (this.held(role, slot.instance).length) this.continueTurn(role, slot.instance);
    }
  }

  /** An idle session that let its handed card wait for HANDED_IDLE_MS. */
  private gaveUp(session: Session): boolean {
    return session.idleSince !== undefined && Date.now() - session.idleSince >= HANDED_IDLE_MS;
  }

  /** The model a role's seed belongs to; an omp model role counts as the model it is assigned to. */
  private async seedModelKey(role: string): Promise<string> {
    const model = this.roleModel(role);
    const ompRole = modelRoleOf(model.model);
    const assigned = ompRole === undefined ? undefined : (await this.modelRoles(false)).find((r) => r.role === ompRole)?.assigned;
    return `${roleModelKey(model)}${assigned ? `=${assigned}` : ""}`;
  }

  /** The seed session a new context of the role forks; undefined without a seed, or when it could not be built. */
  async seed(role: string): Promise<string | undefined> {
    const def = this.requireConfig().roles.get(role);
    if (!def?.seed) return undefined;
    try {
      return await this.seeds.get(def, await this.seedModelKey(role));
    } catch (error) {
      this.notify("wake", `could not build the seed for ${role}`, `${(error as Error).message}; its next session starts without the project overview`);
      return undefined;
    }
  }

  /** Live sessions, busy ones and open board asks (the machine hub's project list). */
  summary(): { sessions: number; busy: number; asks: number } {
    const all = this.sessions.all();
    return { sessions: all.length, busy: all.filter((s) => s.busy).length, asks: all.filter((s) => s.ask).length };
  }

  health(): Health {
    return {
      version: this.version,
      root: this.root,
      socket: this.socket ?? "",
      board: this.boardUrl,
      configError: this.configError,
      trackerError: this.trackerError,
    };
  }

  // ---- sessions

  register(req: RegisterRequest): RegisterResponse {
    const config = this.requireConfig();
    const session = this.sessions.register(req);
    for (const marks of [this.starting, this.wakeFailed, this.exiting]) marks.delete(`${session.role}#${session.instance}`);
    this.stoppedWith.delete(session.role);
    const slotKey = `${session.role}#${session.instance}`;
    const isNew = this.roster.get(session.role, session.instance)?.sessionId !== req.sessionId;
    this.roster.set(session.role, session.instance, req.sessionId, req.cwd, config.roles.get(session.role)?.seed !== undefined);
    this.inbox.rebalance();
    // A new context knows nothing of a card whose wake-up the previous one took.
    if (isNew && !this.inbox.forSession(session).some((i) => i.card !== undefined && i.card === this.handed.get(slotKey)?.id)) this.handed.delete(slotKey);
    this.changed();
    return {
      key: session.key,
      instance: session.instance,
      label: labelOf(config, session.role, session.instance),
      titlePrefix: titlePrefix(config, session.role, session.instance),
      trackerDir: config.trackerDir,
      model: this.roleModel(session.role),
    };
  }

  /** The role's configured model and effort (null = unset). */
  roleModel(role: string): RoleModel {
    return modelOf(this.requireConfig(), role);
  }

  /** Writes `roles.<role>.model` / `.effort` into team.jsonc (comments kept; null removes the key) and reloads. */
  setRoleModel(role: string, model: string | null, effort: string | null): RoleModel {
    if (!this.requireConfig().roles.has(role)) throw new HttpError(404, `team: unknown role ${role}`);
    const file = this.configFile;
    let text = readFileSync(file, "utf8");
    text = setRoleKey(text, role, "model", model ?? undefined);
    text = setRoleKey(text, role, "effort", effort ?? undefined);
    try {
      parseConfig(text, file);
    } catch (error) {
      if (error instanceof ConfigError) throw new HttpError(400, error.message);
      throw error;
    }
    writeFileSync(file, text);
    this.configMtime = -1;
    this.reloadConfig();
    return this.roleModel(role);
  }

  /** omp's chat model roles, cached 10 minutes. */
  async modelRoles(refresh: boolean): Promise<ModelRoleOption[]> {
    if (!refresh && this.modelRoleCache && Date.now() - this.modelRoleCache.at < 10 * 60_000) return this.modelRoleCache.roles;
    const omp = ompPath();
    if (!omp) throw new HttpError(501, "team: omp not found on the hub's PATH");
    const roles = await listModelRoles(omp, this.root);
    this.modelRoleCache = { at: Date.now(), roles };
    return roles;
  }

  /** What a live session reports it runs on. */
  setSessionModel(key: string, model: string | undefined, effort: string | undefined): void {
    const session = this.sessions.get(key);
    if (session.model === model && session.effort === effort) return;
    session.model = model;
    session.effort = effort;
    this.changed();
  }

  /** Which instance and omp session a launch of `role` opens: the roster's session for the slot, or a fresh id. */
  launchPlan(role: string, opts: { instance?: number; fresh?: boolean } = {}): LaunchPlan {
    const config = this.requireConfig();
    const limit = config.instanceLimit(role);
    if (!limit) throw new HttpError(404, `team: unknown role ${role}`);
    let instance = opts.instance;
    if (instance !== undefined) {
      if (!Number.isInteger(instance) || instance < 1 || instance > limit) throw new HttpError(400, `team: ${role} has instances 1–${limit}`);
      const live = this.sessions.instance(role, instance);
      if (live) throw new HttpError(409, `team: ${labelOf(config, role, instance)} is already running (pid ${live.pid})`);
      const start = this.startOf(role, instance);
      if (start) throw new HttpError(409, `team: ${labelOf(config, role, instance)} is starting (${this.startDetail(start)})`);
    } else {
      instance = this.freeSlot(role);
      if (instance === undefined) {
        const one = this.sessions.instance(role, 1);
        throw new HttpError(409, limit === 1 && one ? `team: ${role} is already running (pid ${one.pid})` : `team: all ${limit} ${role} instances are running or paused`);
      }
    }
    const label = labelOf(config, role, instance);
    const cwd = this.launchCwd(role, instance);
    const entry = this.roster.get(role, instance);
    // omp stores sessions per cwd: a session bound elsewhere (e.g. before the role got a worktree) is not resumed.
    if (opts.fresh || !entry || (entry.cwd ?? this.root) !== cwd || this.contextDone(role, instance)) {
      return { role, instance, label, sessionId: randomUUID(), resumed: false, cwd };
    }
    const omp = ompPath();
    if (!omp) throw new HttpError(501, "team: omp not found on the hub's PATH");
    this.refuseOpenSession(omp, label, entry.sessionId);
    return { role, instance, label, sessionId: entry.sessionId, resumed: true, cwd };
  }

  /** A second omp on an open session forks it into a new file, so it must not be launched. */
  private refuseOpenSession(omp: string, label: string, sessionId: string): void {
    if (!leaseHeld(omp, [sessionId]).has(sessionId)) return;
    throw new HttpError(409, `team: ${label}'s session ${sessionId} is open in another omp process; close it there, or start with --new`);
  }

  /** Where `role`'s `instance` runs: its worktree, else the team root. */
  private launchCwd(role: string, instance: number): string {
    return worktreeSlot(this.requireConfig(), this.root, role, instance)?.path ?? this.root;
  }

  /** The directory of a checkout label: `main` (the team root) or a worktree slot like `implementer#2`. */
  private checkoutPath(label: string): string {
    if (label === "main") return this.root;
    const config = this.requireConfig();
    const { role, instance } = this.slotOf(label);
    const slot = worktreeSlot(config, this.root, role, instance);
    if (!slot) throw new HttpError(400, `team: ${label} has no worktree; checkouts: main or a worktree slot`);
    if (!existsSync(slot.path)) throw new HttpError(409, `team: ${slot.label}'s worktree does not exist yet (omp-team worktree prepare ${slot.label})`);
    return slot.path;
  }

  rosterView(): RosterView[] {
    const config = this.requireConfig();
    return this.roster.all().map((e) => ({
      ...e,
      label: labelOf(config, e.role, e.instance),
      live: this.sessions.instance(e.role, e.instance)?.pid ?? null,
    }));
  }

  private slotOf(text: string): { role: string; instance: number } {
    const config = this.requireConfig();
    let to: { role: string; instance?: number };
    try {
      to = parseRecipient(config, text);
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    if (to.role === OWNER) throw new HttpError(400, "team: the owner has no role session");
    return { role: to.role, instance: to.instance ?? 1 };
  }

  /** Makes `sessionId` the session a role slot resumes (e.g. a session started before the team existed). */
  adoptSession(text: string, sessionId: string): RosterView {
    const config = this.requireConfig();
    const { role, instance } = this.slotOf(text);
    if (!SESSION_ID.test(sessionId)) throw new HttpError(400, "team: session ids are lowercase UUIDs");
    const live = this.sessions.instance(role, instance);
    if (live && live.sessionId !== sessionId) throw new HttpError(409, `team: ${labelOf(config, role, instance)} is running another session; stop it first`);
    this.roster.set(role, instance, sessionId, this.launchCwd(role, instance));
    this.changed();
    return this.rosterView().find((e) => e.role === role && e.instance === instance)!;
  }

  forgetSession(text: string): boolean {
    const { role, instance } = this.slotOf(text);
    const done = this.roster.forget(role, instance);
    if (done) this.changed();
    return done;
  }

  unregister(key: string): void {
    const session = this.sessions.drop(key);
    if (session) {
      if (session.pid !== process.pid && this.isAlive(session.pid)) this.exiting.set(`${session.role}#${session.instance}`, session.pid);
      this.keepStopped(session.role);
      this.inbox.rebalance();
      this.changed();
    }
  }

  /** `since` = when the turn began, as the session saw it (default now). */
  setBusy(key: string, busy: boolean, since?: number): void {
    const session = this.sessions.get(key);
    if (session.busy === busy) return;
    session.busy = busy;
    session.busySince = busy ? (since !== undefined && !Number.isNaN(since) ? since : Date.now()) : undefined;
    session.idleSince = busy ? undefined : Date.now();
    if (busy) session.stuckNotified = false;
    else this.scheduler.idle(session.role, session.instance);
    this.changed();
  }

  setProblem(key: string, problem: SessionProblem | undefined): void {
    const session = this.sessions.get(key);
    if (!session.problem && !problem) return;
    session.problem = problem;
    this.changed();
  }

  waitAsk(key: string, id: string, html: string, signal: AbortSignal): Promise<AskReply> {
    const session = this.sessions.get(key);
    if (signal.aborted || session.stopAt !== undefined || session.ask || this.sessions.all().some((s) => s.ask?.id === id)) throw unavailable();
    const ask = new PendingAsk(id, html, signal, () => {
      if (session.ask !== ask) return;
      session.ask = undefined;
      this.changed();
    });
    session.ask = ask;
    this.changed();
    return ask.reply;
  }

  settleAsk(key: string, id: string, accepted: boolean): void {
    const ask = this.sessions.get(key).ask;
    if (ask?.id === id) ask.close(accepted);
  }

  answerAsk(id: string, decision: unknown): Promise<{ detail: string }> {
    const session = this.sessions.all().find((s) => s.ask?.id === id);
    if (!session?.ask || session.stopAt !== undefined) throw unavailable();
    return session.ask.answer(decision);
  }

  /** Long poll; `seenModel` (a roleModelKey) ends it early once the role's model setting differs. */
  async poll(key: string, timeoutMs: number, signal?: AbortSignal, seenModel?: string, hold = false): Promise<PollResponse> {
    const session = this.sessions.get(key);
    session.polls++;
    const deadline = Date.now() + Math.max(0, Math.min(timeoutMs, 60_000));
    const answer = (deliveries: PollResponse["deliveries"]): PollResponse => ({ deliveries, model: this.roleModel(session.role) });
    try {
      for (;;) {
        // Before the inbox: a stopping session takes no deliveries (they rebalance when it unregisters).
        if (session.control) {
          const control = session.control;
          session.control = undefined;
          return { ...answer([]), control };
        }
        if (!hold && !this.paused.has(session)) {
          const items = this.inbox.take(session);
          if (items.length) return answer(items.map((i) => ({ id: i.id, kind: i.kind, content: i.content })));
        }
        if (seenModel !== undefined && seenModel !== roleModelKey(this.roleModel(session.role))) return answer([]);
        const left = deadline - Date.now();
        if (left <= 0 || signal?.aborted || !this.sessions.all().includes(session)) return answer([]);
        const { promise, resolve } = Promise.withResolvers<void>();
        const done = () => {
          clearTimeout(timer);
          session.waiters.delete(done);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, left);
        session.waiters.add(done);
        signal?.addEventListener("abort", done);
        await promise;
      }
    } finally {
      session.polls--;
      session.lastSeen = Date.now();
    }
  }

  ack(key: string, ids: string[]): void {
    const session = this.sessions.get(key);
    this.inbox.ack(session, ids);
    if (!ids.length) return;
    this.scheduler.taken(ids, session.role, session.instance, labelOf(this.requireConfig(), session.role, session.instance));
    this.changed();
  }

  actorOf(key: string | null | undefined): Actor {
    const session = this.sessions.get(key);
    return { role: session.role, instance: session.instance };
  }

  /** Machine policy for one bash call: allow, block, or the command rewritten to run under its locks. */
  checkPolicy(req: PolicyCheckRequest): PolicyCheckResponse {
    const config = this.requireConfig();
    const actor = req.key ? this.actorOf(req.key) : OWNER_ACTOR;
    // A main session running bash is mid-turn, whatever turn state the hub lost (restart, a turn-start post that failed).
    if (req.key && !req.sub) this.setBusy(req.key, true);
    const label = `${actor.role === OWNER ? OWNER : labelOf(config, actor.role, actor.instance)}${req.sub ? " (sub)" : ""}`;
    const decision = decide(config, { ...actor, label, sub: req.sub === true }, req.command);
    if (decision.action === "block") return decision;
    if (decision.action === "allow" || isLockWrapped(req.command, process.execPath, CLI_PATH)) return { action: "allow" };
    return {
      action: "rewrite",
      command: lockCommand(specsFor(config, this.root, decision.resources), label, this.root, req.command, process.execPath, CLI_PATH),
    };
  }

  contract(key: string): string {
    return renderContract(this.requireConfig(), this.root, this.actorOf(key));
  }

  who(): WhoResponse {
    const config = this.requireConfig();
    const sessions = this.sessions
      .all()
      .sort((a, b) => a.role.localeCompare(b.role) || a.instance - b.instance)
      .map((s) => ({
        label: labelOf(config, s.role, s.instance),
        role: s.role,
        instance: s.instance,
        pid: s.pid,
        busy: s.busy,
        busySince: s.busy && s.busySince !== undefined ? new Date(s.busySince).toISOString() : undefined,
        pending: this.inbox.forSession(s).length,
        model: s.model,
        effort: s.effort,
        problem: s.problem,
      }));
    const live = new Set(sessions.map((s) => s.role));
    const idleRoles = [...config.roles.keys()].filter((r) => !live.has(r)).map((role) => ({ role, pending: this.inbox.pendingForRole(role) }));
    return { sessions, idleRoles };
  }

  // ---- cards

  private async load(id: string): Promise<Card> {
    const card = await this.tracker.get(id);
    if (!card) throw new HttpError(404, `team: no card ${id}`);
    return card;
  }

  /** Runs a card write under the mutex and routes right after. */
  private async write<T>(fn: (config: CompiledConfig) => Promise<T>): Promise<T> {
    const config = this.requireConfig();
    const result = await this.mutex.run(() => fn(config));
    this.dirty = true;
    await this.route(); // dirty: the router runs and notifies the board
    return result;
  }

  /** Records a hub write in the card history. */
  private record(config: CompiledConfig, actor: Actor, card: Card, event: Omit<CardEvent, "at" | "actor" | "id">): void {
    this.lastWrite.set(card.id, stateKey(card));
    this.events.append({ at: isoNow(), actor: labelOf(config, actor.role, actor.instance), id: card.id, ...event });
  }

  createCard(actor: Actor, input: CreateInput): Promise<Card> {
    return this.write(async (config) => {
      const prefix = resolvePrefix(config, actor, input.prefix);
      const id = await this.tracker.nextId(prefix);
      const card = planCreate(config, actor, input, id);
      await this.checkDependencies(config, card);
      await this.tracker.write(card);
      this.record(config, actor, card, { op: "create", to: card.status, note: card.note });
      return card;
    });
  }

  moveCard(actor: Actor, input: MoveInput): Promise<Card> {
    return this.write(async (config) => {
      const card = await this.load(input.id);
      if (input.expectAt !== undefined && input.expectAt !== card.at) {
        throw new HttpError(409, `team: ${card.id} changed since you read it (now ${card.status} by ${card.by} at ${card.at}); re-read and retry`);
      }
      const next = planMove(config, actor, card, input.to, input.note, input.assignee);
      const seeded = config.roles.get(actor.role)?.seed !== undefined;
      if (seeded && next.status === config.raw.checklist?.doing) this.checkCardLimit(config, actor, card.id);
      await this.tracker.write(next, card.status);
      this.record(config, actor, next, { op: "move", from: card.status, to: next.status, note: next.note });
      if (seeded) this.roster.addCard(actor.role, actor.instance, card.id);
      return next;
    });
  }

  /** Refuses a card beyond what one context of a seeded role may work. */
  private checkCardLimit(config: CompiledConfig, actor: Actor, id: string): void {
    const { role, instance } = actor;
    const limit = config.roles.get(role)!.cards;
    const held = this.held(role, instance).map((c) => c.id);
    if (held.length >= limit) throw new WorkflowError(`team: ${labelOf(config, role, instance)} already holds ${held.join(", ")}; finish one first`);
    const worked = this.roster.get(role, instance)?.cards ?? [];
    if (worked.length >= limit && !worked.includes(id)) throw new WorkflowError("team: end the turn; the hub gives you this card in a new context");
    for (const [key, card] of this.handed) {
      const other = Number(key.slice(role.length + 1));
      if (card.id !== id || !key.startsWith(`${role}#`) || other === instance) continue;
      const live = this.sessions.instance(role, other);
      if (live && !this.gaveUp(live)) throw new WorkflowError(`team: ${id} was handed to ${labelOf(config, role, other)}`);
    }
  }

  /** Changes a card's checklist; the instance building the card hears of the owner's ticks. */
  checklistCard(actor: Actor, id: string, change: ChecklistChange): Promise<Card> {
    return this.write(async (config) => {
      const card = await this.load(id);
      const next = planChecklist(config, actor, card, change);
      await this.tracker.write(next);
      const { add = [], done = [], undone = [], todo = [], untodo = [], remove = [], edit = [] } = change;
      const ids = (verb: string, list: number[]) => (list.length ? [`${verb} ${list.join(", ")}`] : []);
      const parts = [
        ...add.map((text) => `added "${text.trim()}"`),
        ...ids("done", done),
        ...ids("not done", undone),
        ...ids("ticked", todo),
        ...ids("unticked", untodo),
        ...ids("edited", edit.map((e) => e.id)),
        ...ids("removed", remove),
      ];
      this.record(config, actor, next, { op: "checklist", note: cut(parts.join("; "), 200) });
      const instance = card.actors?.[card.by];
      if (actor.role === OWNER && card.status === config.raw.checklist?.doing && instance !== undefined && config.roles.has(card.by)) {
        const before = new Map(card.checklist?.map((i) => [i.id, i]));
        const lines = [
          ...(next.checklist ?? []).flatMap((i) => {
            const was = before.get(i.id);
            if (i.todo && !was?.todo) return [`the owner ticked item ${i.id} "${i.text}" to implement.`];
            if (i.todo && was?.text !== i.text) return [`the owner changed item ${i.id} to "${i.text}".`];
            return was?.todo && !i.todo ? [`the owner unticked item ${i.id} "${i.text}": don't build it.`] : [];
          }),
          ...remove.flatMap((gone) => (before.get(gone)?.todo ? [`the owner removed item ${gone} "${before.get(gone)!.text}": don't build it.`] : [])),
        ];
        if (lines.length) {
          const content = lines.map((line) => `[cards] ${card.id}: ${line}`).join("\n");
          this.inbox.enqueue({ to: { role: card.by, instance }, kind: "ping", content, card: card.id, from: "cards" });
        }
      }
      return next;
    });
  }

  commentCard(actor: Actor, id: string, text: string, to?: string[]): Promise<Card> {
    return this.write(async (config) => {
      const card = await this.load(id);
      const next = planComment(config, actor, card, text, to);
      await this.tracker.write(next);
      const flat = text.trim().replace(/\s*\r?\n\s*/g, " ");
      this.record(config, actor, next, { op: "comment", recipients: to?.length ? to : undefined, note: cut(flat, 200) });
      if (to?.includes(OWNER) && actor.role !== OWNER) {
        const from = labelOf(config, actor.role, actor.instance);
        this.chatLog.append({ from, to: [OWNER], text: text.trim(), card: card.id, items: [] });
        this.notify("owner-ping", `${from} on ${card.id}`, `${String(card.title ?? "")}: ${cut(flat, 300)}`);
      }
      return next;
    });
  }

  updateCard(actor: Actor, id: string, set?: Record<string, unknown>, unset?: string[], note?: string, expectAt?: string): Promise<Card> {
    return this.write(async (config) => {
      const card = await this.load(id);
      if (expectAt !== undefined && expectAt !== card.at) {
        throw new HttpError(409, `team: ${card.id} changed since you read it (now ${card.status} by ${card.by} at ${card.at}); re-read and retry`);
      }
      const next = planUpdate(config, actor, card, set, unset, note);
      if (set && "dependsOn" in set) await this.checkDependencies(config, next);
      await this.tracker.write(next);
      this.record(config, actor, next, { op: "update", fields: [...Object.keys(set ?? {}), ...(unset ?? [])], note });
      return next;
    });
  }

  private async checkDependencies(config: CompiledConfig, card: Card): Promise<void> {
    if (!config.raw.dependsOn || card.dependsOn === undefined) return;
    const ids = new Set((await this.tracker.list()).map((c) => c.id));
    checkDependsOn(config, card, (id) => ids.has(id));
  }

  async getCard(id: string): Promise<Card> {
    this.requireConfig();
    return this.load(id);
  }

  async listCards(filter: { status?: string; prefix?: string; assignee?: string; limit?: number }): Promise<{ cards: Card[]; total: number }> {
    this.requireConfig();
    const all = (await this.tracker.list()).filter(
      (c) =>
        (!filter.status || c.status === filter.status) &&
        (!filter.prefix || c.id.startsWith(`${filter.prefix}-`)) &&
        (!filter.assignee || c.assignee === filter.assignee),
    );
    all.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return { cards: all.slice(0, filter.limit ?? 50), total: all.length };
  }

  /** Cards waiting on the session's role (and instance) and on no unfinished dependency, oldest first, plus its undelivered inbox items. */
  async queue(key: string): Promise<{ cards: Card[]; pending: { kind: string; content: string }[] }> {
    const config = this.requireConfig();
    const session = this.sessions.get(key);
    const all = await this.tracker.list();
    const byId = new Map(all.map((c) => [c.id, c]));
    const cards = all.filter((c) => {
      if (nextOwner(config, c)?.role !== session.role || waitsFor(config, c, byId).length) return false;
      const n = c.actors?.[session.role];
      return n === undefined || n === session.instance || !this.sessions.instance(session.role, n);
    });
    cards.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return { cards, pending: this.inbox.forSession(session).map((i) => ({ kind: i.kind, content: i.content })) };
  }

  // ---- messaging

  /** One message to roles, instances or the owner, kept in the team chat. A recipient that is refused refuses it all. */
  send(from: Actor, input: { to: string[]; verb?: string; text: string; card?: string }): SendResponse {
    const config = this.requireConfig();
    const fromLabel = labelOf(config, from.role, from.instance);
    const body = `${input.verb ? `${input.verb} ` : ""}${input.text.trim()}`.trim();
    if (!body) throw new HttpError(400, "team: a message needs text or a verb");
    const recipients = new Map(input.to.map((text) => this.recipient(config, from, text, input.verb)).map((to) => [labelOf(config, to.role, to.instance), to]));
    if (!recipients.size) throw new HttpError(400, "team: a message needs a recipient");
    const items: { to: string; id: string }[] = [];
    for (const [label, to] of recipients) {
      if (to.role === OWNER) {
        this.notify("owner-ping", `message from ${fromLabel}`, cut(body.replace(/\s*\r?\n\s*/g, " "), 300));
        continue;
      }
      const content =
        `[team] ${fromLabel} → ${label}: ${body}${input.card ? ` (card ${input.card})` : ""}\n` +
        (from.role === OWNER
          ? "This is the owner (the human); they read what you end your turn with in the team chat."
          : `Reply with team_send to "${fromLabel}" only when they need an answer or a result; never just to acknowledge.`);
      items.push({ to: label, id: this.inbox.enqueue({ to, kind: "message", content, card: input.card, from: fromLabel }).id });
    }
    this.chatLog.append({ from: fromLabel, to: [...recipients.keys()], text: body, card: input.card, items });
    this.changed();

    const reached: string[] = [];
    const waiting: string[] = [];
    for (const [label, to] of recipients) {
      if (to.role === OWNER) {
        reached.push("the owner's team chat");
        continue;
      }
      const live = this.sessions.ofRole(to.role).filter((s) => to.instance === undefined || s.instance === to.instance);
      const free = live.find((s) => !this.paused.has(s));
      if (free) reached.push(labelOf(config, free.role, free.instance));
      else if (live.length) waiting.push(`${label} is paused; it gets this when the owner resumes it`);
      else waiting.push(`no live ${label} session; it gets this when one starts (${this.inbox.pendingForRole(to.role)} pending)`);
    }
    return { status: waiting.length ? "queued" : "delivered", detail: [...(reached.length ? [`delivered to ${reached.join(", ")}`] : []), ...waiting].join("; ") };
  }

  /** Who `text` names, checked against what `from` may send there. */
  private recipient(config: CompiledConfig, from: Actor, text: string, verbName?: string): { role: string; instance?: number } {
    let to: { role: string; instance?: number };
    try {
      to = parseRecipient(config, text);
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    if (to.role === OWNER && from.role === OWNER) throw new HttpError(400, "team: you are the owner; name a role");
    if (verbName) {
      const verb = config.raw.verbs?.[verbName];
      if (!verb) throw new HttpError(400, `team: unknown verb ${verbName} (verbs: ${Object.keys(config.raw.verbs ?? {}).join(", ") || "none"})`);
      if (verb.from && !verb.from.includes(from.role) && from.role !== OWNER) {
        throw new HttpError(400, `team: only ${verb.from.join(", ")} send ${verbName}`);
      }
      if (verb.to && !verb.to.includes(to.role)) throw new HttpError(400, `team: ${verbName} goes to ${verb.to.join(", ")}, not ${to.role}`);
    }
    return to;
  }

  // ---- board

  async board(): Promise<BoardData> {
    const config = this.requireConfig();
    let cards: Card[] = [];
    try {
      cards = await this.tracker.list();
      this.trackerError = undefined;
    } catch (error) {
      if (!(error instanceof TrackerError)) throw error;
      this.trackerError = error.message;
    }
    const byId = new Map(cards.map((c) => [c.id, c]));
    const placed = cards.map((card) => {
      const column = config.columns.find((col) => col.statuses.some((e) => e.status === card.status && matches(config, e.when, card)));
      const drops: Record<string, string | null> = {};
      for (const col of config.columns) {
        const rule = (col.drop ?? col.statuses).find((e) => matches(config, e.when, card));
        drops[col.id] = rule?.status ?? null;
      }
      const last = Array.isArray(card.comments) ? card.comments.at(-1) : undefined;
      const next = nextOwner(config, card)?.role ?? null;
      const blockedBy = waitsFor(config, card, byId);
      const open = next !== null || card.status === config.raw.checklist?.doing || config.raw.checklist?.waits.includes(card.status);
      return {
        ...card,
        next,
        column: column?.id ?? null,
        drops,
        ownerPing: !!last && last.by !== OWNER && Array.isArray(last.to) && last.to.includes(OWNER),
        ownerWaits: blockedBy.includes(OWNER) || (!!open && toDecide(card).length > 0),
        blockedBy,
      };
    });
    const routed = new Set(config.raw.nextOwner.flatMap((rule) => (Array.isArray(rule.status) ? rule.status : [rule.status])));
    return {
      asks: this.sessions.all().flatMap(({ ask, role, instance }) => ask ? [{
        id: ask.id, at: ask.at, role, instance, label: labelOf(config, role, instance), fields: ask.fields, hasMedia: ask.hasMedia,
      }] : []).sort((a, b) => a.at.localeCompare(b.at)),
      root: this.root,
      trackerDir: config.trackerDir,
      trackerError: this.trackerError,
      configError: this.configError,
      columns: config.columns.map((c) => ({ id: c.id, label: c.label, active: c.statuses.some((e) => routed.has(e.status)) })),
      statuses: config.statuses,
      checklists: config.raw.checklist !== undefined,
      roles: [...config.roles.values()].map((r) => ({
        name: r.name,
        tag: r.tag,
        emoji: r.emoji,
        maxInstances: r.maxInstances,
        model: r.model ?? null,
        effort: r.effort ?? null,
        whenStopped: r.whenStopped,
      })),
      prefixes: Object.fromEntries(config.roleOfPrefix),
      cards: placed,
      who: this.who(),
      inbox: this.inbox.all().map((i) => ({ ...i, to: labelOf(config, i.to.role, i.to.instance) })),
      locks: readLocks(config, this.root),
      reports: [...config.reports].map(([id, r]) => ({ id, title: r.title, kind: r.kind })),
      tmux: tmuxPath() !== null,
      tmuxSession: config.tmuxSession,
      roster: this.rosterView(),
      schedules: this.scheduler.list(config),
      notices: this.notifier.recent().slice(0, 20),
      environments: this.envs.list(),
      workflow: {
        statuses: config.statuses.map((id) => ({ id, description: config.statusDescription.get(id) })),
        transitions: config.raw.transitions.map((t) => ({
          by: t.by,
          from: t.from === "*" ? config.statuses : t.from,
          to: t.to === "*" ? config.statuses : t.to,
          when: describeCondition(t.when) || undefined,
        })),
      },
      crew: [...config.roles.values()].flatMap((r) =>
        Array.from({ length: r.maxInstances }, (_, i) => {
          const label = labelOf(config, r.name, i + 1);
          const start = this.startOf(r.name, i + 1);
          return {
            label,
            role: r.name,
            instance: i + 1,
            branch: worktreeSlot(config, this.root, r.name, i + 1)?.branch,
            lastEvent: this.events.lastBy(label),
            focus: focusOf({ label, role: r.name }, placed, this.events),
            starting: start && { since: new Date(start.since).toISOString(), detail: this.startDetail(start) },
            paused: this.paused.since(r.name, i + 1),
          };
        }),
      ),
      messages: this.inbox
        .history()
        .filter(({ item }) => config.roles.has(item.to.role))
        .slice(0, 50)
        .map(({ item, taken }) => ({
          id: item.id,
          at: item.at,
          from: item.from ?? "hub",
          to: labelOf(config, item.to.role, item.to.instance),
          kind: item.kind,
          card: item.card,
          text: messageText(item.content),
          takenBy: taken && labelOf(config, item.to.role, taken.instance),
          takenAt: taken?.at,
        })),
      moves: this.events
        .recent(200)
        .filter((e) => e.op === "move" || e.op === "create")
        .slice(0, 30),
    };
  }

  /** The activity feed: newest first, `limit` clamped to 1..500. */
  activity(limit: number): ActivityItem[] {
    const n = Math.min(500, Math.max(1, Math.floor(Number.isFinite(limit) ? limit : 200)));
    const config = this.requireConfig();
    return buildActivity({ events: this.events.recent(n), envs: this.envs.list(), schedules: this.scheduler.list(config), notices: this.notifier.recent() }, n);
  }

  // ---- environments

  /** The env actor of a session key; no key: the owner (CLI, board). */
  envActor(key?: string): EnvActor {
    const config = this.requireConfig();
    if (!key) return { role: OWNER, instance: 0, label: OWNER, checkout: "main" };
    const s = this.sessions.get(key);
    if (!s) throw new HttpError(401, "team: unknown session key; re-register (restart omp or /team)");
    const slot = worktreeSlot(config, this.root, s.role, s.instance);
    return { role: s.role, instance: s.instance, label: labelOf(config, s.role, s.instance), checkout: slot?.label ?? "main" };
  }

  envList(key?: string): EnvView[] {
    return this.envs.list(this.envActor(key));
  }

  async envAction(key: string | undefined, input: EnvRequest, waitSeconds = 0): Promise<EnvActionResponse> {
    const actor = this.envActor(key);
    const res = this.envs.request(actor, input);
    const wait = Math.min(600, Math.max(0, Math.floor(waitSeconds)));
    if (!res.op || wait === 0) return res;
    const { text } = await this.envs.wait(res.op.id, wait * 1000, actor.label);
    return { op: res.op, text };
  }

  envLogs(copy: string, q: { service?: string; task?: string; lines?: number }) {
    return this.envs.logs(copy, q);
  }

  // ---- console services

  prompts() {
    return listPrompts(this.requireConfig(), this.root);
  }

  savePrompt(path: string, text: string, expectMtime: number | null) {
    const saved = savePrompt(this.requireConfig(), this.root, path, text, expectMtime);
    this.changed();
    return saved;
  }

  private report(id: string) {
    const report = this.requireConfig().reports.get(id);
    if (!report) throw new HttpError(404, `team: no report ${id}`);
    return report;
  }

  /** An allure-history report's runs, or a files report's files. */
  reportContent(id: string): { runs: RunCard[] } | { files: ReportFile[] } {
    const report = this.report(id);
    return report.kind === "files" ? { files: listReportFiles(this.root, report.dir, report.glob) } : { runs: readRuns(this.root, report.file) };
  }

  reportFile(id: string, path: string): Promise<Response> {
    const report = this.report(id);
    if (report.kind !== "files") throw new HttpError(400, `team: report ${id} is a run log, not a folder`);
    return readReportFile(this.root, report.dir, report.glob, path);
  }

  deleteReportRun(id: string, uuid: string): void {
    const report = this.report(id);
    if (report.kind !== "allure-history") throw new HttpError(400, `team: report ${id} has no runs to delete`);
    deleteRun(this.root, report.file, uuid);
    this.changed();
  }

  /** Opens (or resumes) an omp session bound to `role` in a tmux window (new tmux session when it does not exist). */
  async startSession(role: string, opts: { instance?: number; fresh?: boolean } = {}): Promise<{ detail: string }> {
    const config = this.requireConfig();
    if (!config.instanceLimit(role)) throw new HttpError(404, `team: unknown role ${role}`);
    const tmux = tmuxPath();
    if (!tmux) throw new HttpError(501, "team: starting sessions from the board needs tmux");
    const omp = ompPath();
    if (!omp) throw new HttpError(501, "team: omp not found on the hub's PATH");
    const plan = this.launchPlan(role, opts);
    const key = `${role}#${plan.instance}`;
    const mark: StartMark = { since: Date.now(), step: "preparing worktree" };
    this.starting.set(key, mark);
    this.changed();
    try {
      return await this.launch(plan, mark);
    } catch (error) {
      if (this.starting.get(key) === mark) this.starting.delete(key);
      this.changed();
      throw error;
    }
  }

  private async launch(plan: LaunchPlan, mark: StartMark): Promise<{ detail: string }> {
    const config = this.requireConfig();
    const role = plan.role;
    const tmux = tmuxPath()!;
    const omp = ompPath()!;
    const slot = worktreeSlot(config, this.root, role, plan.instance);
    if (!plan.resumed && config.roles.get(role)?.seed) {
      mark.step = "warming up";
      this.changed();
      plan.fork = await this.seed(role);
      mark.step = "preparing worktree";
    }
    if (slot) {
      try {
        await prepareWorktree(config, this.root, slot, {
          onWait: (resource) => {
            mark.waitingFor = resource;
            this.changed();
          },
          onSetup: () => {
            mark.waitingFor = undefined;
            mark.step = "setting up worktree";
            this.changed();
          },
        });
      } catch (error) {
        throw new HttpError(500, (error as Error).message);
      }
      if (plan.resumed) this.refuseOpenSession(omp, plan.label, plan.sessionId);
    }
    // The slot may have been taken from a terminal while the seed or the worktree was prepared.
    const live = this.sessions.instance(role, plan.instance);
    if (live) throw new HttpError(409, `team: ${plan.label} is already running (pid ${live.pid})`);
    mark.waitingFor = undefined;
    mark.step = "opening omp";
    const s = config.tmuxSession;
    const exists = Bun.spawnSync([tmux, "has-session", "-t", `=${s}`], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
    const where = exists ? ["new-window", "-d", "-t", `${s}:`] : ["new-session", "-d", "-s", s];
    const window = plan.instance === 1 ? role : `${role}-${plan.instance}`;
    const env = ["-e", `OMP_TEAM_ROLE=${role}`, "-e", `OMP_TEAM_INSTANCE=${plan.instance}`];
    const args = [omp, ...launchSessionArgs(plan), ...launchModelArgs(this.roleModel(role).model)];
    const out = Bun.spawnSync([tmux, ...where, "-n", window, "-c", plan.cwd, ...env, ...args], { stderr: "pipe", stdout: "ignore" });
    if (out.exitCode !== 0) throw new HttpError(500, `team: tmux failed: ${out.stderr.toString().trim()}`);
    mark.launchedAt = Date.now();
    this.changed();
    const how = plan.resumed ? `resumed session ${plan.sessionId.slice(0, 8)}` : "new session";
    return { detail: `started ${plan.label} (${how}) in tmux session ${s} (tmux attach -t ${s})` };
  }

  /** The slot's start in flight. */
  private startOf(role: string, instance: number): StartMark | undefined {
    const mark = this.starting.get(`${role}#${instance}`);
    return mark && !startExpired(mark) ? mark : undefined;
  }

  private isStarting(role: string, instance: number): boolean {
    return this.startOf(role, instance) !== undefined;
  }

  /** What a start in flight is doing, for the board and the 409 of a second start. */
  private startDetail(mark: StartMark): string {
    if (!mark.waitingFor) return mark.step;
    const held = readLocks(this.requireConfig(), this.root).find((l) => l.resource === mark.waitingFor)?.holders.map((h) => h.label) ?? [];
    return `waiting for ${mark.waitingFor}${held.length ? `, held by ${held.join(", ")}` : ""}`;
  }

  /** The first slot of `role` neither live, starting nor paused. */
  private freeSlot(role: string): number | undefined {
    const limit = this.requireConfig().instanceLimit(role);
    for (let n = 1; n <= limit; n++) if (!this.sessions.instance(role, n) && !this.isStarting(role, n) && !this.paused.has({ role, instance: n })) return n;
    return undefined;
  }

  /**
   * Drops expired starts, failure marks older than STARTING_MS and exiting omps that are gone; true when any went (their
   * slots' items may start a session again).
   */
  private settleStarts(): boolean {
    let settled = false;
    for (const [key, mark] of this.starting) {
      if (!startExpired(mark)) continue;
      this.starting.delete(key);
      settled = true;
    }
    for (const [key, at] of this.wakeFailed) {
      if (Date.now() - at < STARTING_MS) continue;
      this.wakeFailed.delete(key);
      settled = true;
    }
    for (const [key, pid] of this.exiting) {
      if (this.isAlive(pid)) continue;
      this.exiting.delete(key);
      settled = true;
    }
    return settled;
  }

  /**
   * A wake, message or ping placed with no live session to take it starts one when its role has `whenStopped: "start"`:
   * the addressed instance, else the first free slot. One start per slot at a time; a role with a start in flight takes
   * its pool items when it registers. A failed start leaves the item queued and notifies the owner.
   */
  private startOnWake(item: InboxItem): void {
    if (item.kind === "queue" || this.config?.roles.get(item.to.role)?.whenStopped !== "start") return;
    const { role } = item.to;
    let instance = item.to.instance;
    if (instance === undefined) {
      if (this.sessions.ofRole(role).length) return;
      const limit = this.config.instanceLimit(role);
      for (let n = 1; n <= limit; n++) if (this.isStarting(role, n)) return;
      instance = this.freeSlot(role);
    } else if (this.sessions.instance(role, instance) || this.isStarting(role, instance) || this.paused.has({ role, instance })) return;
    if (instance === undefined || this.startBlocked(`${role}#${instance}`)) return;
    this.startSlot(role, instance, `its ${item.kind} from ${item.from ?? "the hub"} stays in the inbox`);
  }

  /** No start on the hub's own account: one just failed, or the slot's stopped omp has not exited and holds the session's lease. */
  private startBlocked(key: string): boolean {
    const failedAt = this.wakeFailed.get(key);
    if (failedAt !== undefined && Date.now() - failedAt < STARTING_MS) return true;
    const exiting = this.exiting.get(key);
    if (exiting !== undefined && this.isAlive(exiting)) return true;
    this.exiting.delete(key);
    return false;
  }

  /** Starts a slot without the owner asking; `waits` = what stays undone when it fails, for his notice. */
  private startSlot(role: string, instance: number, waits: string): void {
    const key = `${role}#${instance}`;
    const started = this.startSession(role, { instance });
    // startSession marks the slot before its first await; this keeps the mark for a replaced (stubbed) start too.
    if (!this.starting.has(key)) this.starting.set(key, { since: Date.now(), launchedAt: Date.now(), step: "opening omp" });
    started.then(
      () => this.changed(),
      (error: unknown) => {
        this.starting.delete(key);
        this.startFailed(role, instance, error, waits);
      },
    );
  }

  private startFailed(role: string, instance: number, error: unknown, waits: string): void {
    this.wakeFailed.set(`${role}#${instance}`, Date.now());
    this.notify("wake", `could not start ${labelOf(this.requireConfig(), role, instance)}`, `${(error as Error).message}; ${waits}`);
  }

  /**
   * Asks a live session (through its next poll) to end its turn or exit. A stop that has not unregistered after the
   * grace period gets SIGTERM (an omp on an older extension, or a wedged one).
   */
  controlSession(role: string, instance: number, action: SessionControl): { detail: string } {
    const config = this.requireConfig();
    if (!config.instanceLimit(role)) throw new HttpError(404, `team: unknown role ${role}`);
    const label = labelOf(config, role, instance);
    const live = this.sessions.instance(role, instance);
    if (!live) throw new HttpError(409, `team: ${label} is not running`);
    if (action === "interrupt") {
      if (!live.busy) throw new HttpError(409, `team: ${label} is idle`);
      live.control = "interrupt";
      this.sessions.wake(live);
      return { detail: `interrupting ${label}'s turn` };
    }
    if (live.stopAt !== undefined) return { detail: `${label} is already stopping` };
    live.stopAt = Date.now();
    live.control = "stop";
    this.keepStopped(role);
    this.sessions.wake(live);
    setTimeout(() => {
      if (!this.sessions.all().includes(live) || live.pid === process.pid || !this.isAlive(live.pid)) return;
      try {
        this.kill(live.pid);
      } catch {
        // exited meanwhile
      }
    }, this.stopGraceMs).unref();
    return { detail: `stopping ${label} (pid ${live.pid})` };
  }

  /** Ends the session's turn and withholds its deliveries until `play`; the process and the omp session stay open. */
  pause(role: string, instance: number): { detail: string } {
    const label = this.slotLabel(role, instance);
    this.paused.set(role, instance, true);
    const live = this.sessions.instance(role, instance);
    if (live) {
      // Also for a session the hub believes idle: its turn state may lag.
      live.control ??= "interrupt";
      this.sessions.wake(live);
    }
    this.inbox.rebalance();
    this.changed();
    return { detail: `paused ${label}` };
  }

  /** Forces an agent on: ends its pause or its stuck turn, opens its session when none runs, and tells it to continue. */
  async play(role: string, instance: number): Promise<{ detail: string }> {
    const label = this.slotLabel(role, instance);
    const live = this.sessions.instance(role, instance);
    if (live?.ask) throw new HttpError(409, `team: ${label} waits for your answer to its question`);
    if (live?.stopAt !== undefined) throw new HttpError(409, `team: ${label} is shutting down`);
    this.paused.set(role, instance, false);
    // Between cards: the hub hands the slot its next one, there is nothing to continue.
    const between = !live?.busy && !!this.requireConfig().roles.get(role)?.seed && !this.handed.has(`${role}#${instance}`) && !this.held(role, instance).length;
    if (between && live) {
      this.inbox.rebalance();
      this.changed();
      return { detail: `${label} takes its next card` };
    }
    if (live) {
      if (live.busy) live.control = "interrupt";
      this.continueTurn(role, instance);
      return { detail: `${label} continues` };
    }
    if (this.isStarting(role, instance)) {
      if (!between) this.continueTurn(role, instance);
      return { detail: `${label} continues once it is up` };
    }
    const started = this.startSession(role, { instance });
    // Only with a start under way: a refused one (no tmux) leaves no message behind.
    if (!between && this.isStarting(role, instance)) this.continueTurn(role, instance);
    return started;
  }

  private continueTurn(role: string, instance: number): void {
    const waiting = this.inbox.all().some((i) => i.content === CONTINUE && i.to.role === role && i.to.instance === instance);
    if (!waiting) this.inbox.enqueue({ to: { role, instance }, kind: "wake", content: CONTINUE, from: OWNER });
    const live = this.sessions.instance(role, instance);
    if (live) this.sessions.wake(live);
    this.inbox.rebalance();
    this.changed();
  }

  private slotLabel(role: string, instance: number): string {
    const config = this.requireConfig();
    const limit = config.instanceLimit(role);
    if (!limit) throw new HttpError(404, `team: unknown role ${role}`);
    if (!Number.isInteger(instance) || instance < 1 || instance > limit) throw new HttpError(400, `team: ${role} has instances 1–${limit}`);
    return labelOf(config, role, instance);
  }

  private slots(): { role: string; instance: number }[] {
    return [...this.requireConfig().roles.values()].flatMap((r) => Array.from({ length: r.maxInstances }, (_, i) => ({ role: r.name, instance: i + 1 })));
  }

  /** Pauses every live session. */
  pauseAll(): { detail: string } {
    const live = this.sessions.all().filter((s) => !this.paused.has(s));
    for (const s of live) this.pause(s.role, s.instance);
    return { detail: live.length ? `paused ${live.length} session${live.length === 1 ? "" : "s"}` : "no session to pause" };
  }

  /** Plays every slot that is paused, stopped on an error or not running; healthy sessions keep their turn. */
  playAll(): Promise<{ detail: string }> {
    const held = this.slots().filter(({ role, instance }) => {
      const live = this.sessions.instance(role, instance);
      if (live?.ask) return false;
      return this.paused.has({ role, instance }) || live?.problem?.kind === "error" || (!live && !this.isStarting(role, instance));
    });
    return this.each(held, "resumed", (s) => this.play(s.role, s.instance));
  }

  /** Runs `fn` for the slots one after another; failures are listed, not fatal. */
  private async each(slots: { role: string; instance: number }[], done: string, fn: (slot: { role: string; instance: number }) => Promise<unknown>): Promise<{ detail: string }> {
    if (!slots.length) return { detail: "every session is already running" };
    const failed: string[] = [];
    for (const s of slots) {
      try {
        await fn(s);
      } catch (error) {
        failed.push(`${labelOf(this.requireConfig(), s.role, s.instance)}: ${(error as Error).message}`);
      }
    }
    if (failed.length === slots.length) throw new HttpError(500, `team: no session ${done} (${failed.join("; ")})`);
    return { detail: [`${done} ${slots.length - failed.length} of ${slots.length} sessions`, ...failed].join("; ") };
  }

  /** Opens (or resumes) every crew slot that is not running or paused, without starting a turn. */
  async startAll(): Promise<{ detail: string }> {
    const config = this.requireConfig();
    if (!tmuxPath()) throw new HttpError(501, "team: starting sessions from the board needs tmux");
    if (!ompPath()) throw new HttpError(501, "team: omp not found on the hub's PATH");
    const idle = this.slots().filter((s) => !this.sessions.instance(s.role, s.instance) && !this.isStarting(s.role, s.instance) && !this.paused.has(s));
    return this.each(idle, "started", (s) => this.startSession(s.role, { instance: s.instance }));
  }

  /** Asks every live session to stop (each gets SIGTERM after the grace period, as a single stop). */
  stopAll(): { detail: string } {
    const live = this.sessions.all().filter((s) => s.stopAt === undefined);
    if (!live.length) return { detail: "no session to stop" };
    for (const s of live) this.controlSession(s.role, s.instance, "stop");
    return { detail: `stopping ${live.length} session${live.length === 1 ? "" : "s"}` };
  }

  /** Stops a live session, waits for its omp to exit, and resumes the same session in tmux. */
  async restartSession(role: string, instance: number): Promise<{ detail: string }> {
    const config = this.requireConfig();
    if (!config.instanceLimit(role)) throw new HttpError(404, `team: unknown role ${role}`);
    if (!tmuxPath()) throw new HttpError(501, "team: starting sessions from the board needs tmux");
    if (!ompPath()) throw new HttpError(501, "team: omp not found on the hub's PATH");
    const label = labelOf(config, role, instance);
    const live = this.sessions.instance(role, instance);
    this.controlSession(role, instance, "stop");
    // The pid, not the unregister: the extension unregisters before omp exits, and a held lease blocks the resume.
    const deadline = Date.now() + this.stopGraceMs + 5_000;
    while (live && this.isAlive(live.pid)) {
      if (Date.now() > deadline) throw new HttpError(504, `team: ${label} did not stop`);
      await Bun.sleep(100);
    }
    if (live && this.sessions.all().includes(live)) this.unregister(live.key);
    this.stoppedWith.delete(role);
    // Its pending inbox may have started it already (whenStopped: "start").
    if (this.isStarting(role, instance)) return { detail: `restarted ${label} for its pending inbox` };
    const started = await this.startSession(role, { instance });
    return { detail: `restarted ${label}: ${started.detail}` };
  }

  schedules() {
    return this.scheduler.list(this.requireConfig());
  }

  async runSchedule(id: string) {
    return this.scheduler.runNow(this.requireConfig(), id);
  }

  contractFor(role: string, instance = 1): string {
    const config = this.requireConfig();
    if (!config.roles.has(role)) throw new HttpError(404, `team: unknown role ${role}`);
    return renderContract(config, this.root, { role, instance });
  }

  nextOf(card: Card): string | null {
    return nextOwner(this.requireConfig(), card)?.role ?? null;
  }
}

/**
 * Sets (or with undefined removes) `roles.<role>.<key>` in JSONC text, keeping comments and the role object's layout:
 * a one-line role stays on one line, a multi-line one gets the new key on its own line.
 */
function setRoleKey(text: string, role: string, key: string, value: string | undefined): string {
  const node = findNodeAtLocation(parseTree(text)!, ["roles", role])!;
  const raw = text.slice(node.offset, node.offset + node.length);
  const indent = /\n([ \t]*)"/.exec(raw)?.[1];
  const sep = indent === undefined ? ", " : `,\n${indent}`;
  const edits = modify(text, ["roles", role, key], value, {}).map((e) => ({ ...e, content: e.content.replace(/^,/, sep) }));
  return applyEdits(text, edits);
}

function modelOf(config: CompiledConfig, role: string): RoleModel {
  const def = config.roles.get(role);
  return { model: def?.model ?? null, effort: def?.effort ?? null };
}

/** Maps engine/tracker errors to HTTP statuses. */
export function toHttpError(error: unknown): HttpError | undefined {
  if (error instanceof HttpError) return error;
  if (error instanceof WorkflowError) return new HttpError(/ may not /.test(error.message) || /only .* edits/.test(error.message) ? 403 : 400, error.message);
  if (error instanceof TrackerError) return new HttpError(503, `team: tracker broken: ${error.message}`);
  if (error instanceof ConfigError) return new HttpError(503, `team: config invalid: ${error.message}`);
  return undefined;
}

