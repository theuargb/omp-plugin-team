// omp-team extension: binds a main session to a team role, registers the team_* tools, delivers the role's inbox
// (messages, card wake-ups, pings) into the session, injects the role contract into the system prompt and guards the
// card tracker. All rules live in the hub (hot-reloaded config); this file stays a thin client.
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import pkg from "../../package.json" with { type: "json" };
import { HubClient, HubError, isConnectionError } from "../client/hub-client.ts";
import { findTeamRoot } from "../shared/paths.ts";
import { envDetail, envLine } from "../env/format.ts";
import type { EnvActionResponse, EnvView } from "../env/types.ts";
import {
  type Delivery,
  EFFORTS,
  type Effort,
  type Health,
  modelRoleOf,
  type PolicyCheckResponse,
  type PollResponse,
  type RegisterResponse,
  type RoleModel,
  roleModelKey,
  type SendResponse,
  type SessionProblem,
  type WhoResponse,
} from "../shared/protocol.ts";
import type { Card, ChecklistItem } from "../workflow/types.ts";
import { registerAsk } from "./ask.ts";
import { checkToolCall } from "./guard.ts";
import { cardText, checklistLine } from "./card-text.ts";
import { applyTitle, titleOnInput } from "./title.ts";

/** How long an interrupted turn may take to end before the next poll. */
const ABORT_WAIT_MS = 10_000;

const ROLE_ENTRY = "omp-team.role";
const MESSAGE_TYPE = "omp-team";
const POLL_TIMEOUT_MS = 25_000;
const RETRY_MS = HubClient.RETRY_MS;
const HEALTH_EVERY_MS = 30_000;
const POLICY_TIMEOUT_MS = 1_000;
const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));

interface CardLike {
  id: string;
  title?: string;
  status: string;
  by?: string;
  at?: string;
  severity?: string;
  note?: string;
  assignee?: string;
  comments?: unknown[];
  checklist?: ChecklistItem[];
}

interface Bound {
  role: string;
  instance: number;
  key: string;
  label: string;
  titlePrefix: string;
  trackerDir: string;
}

interface Admission {
  text: string;
  ids: string[];
  phase: "submitting" | "accepted" | "failed";
}

interface SessionState {
  sessionId: string;
  root: string;
  /** The session's working directory (a worktree role's worktree). */
  cwd: string;
  client: HubClient;
  bound?: Bound;
  abort?: AbortController;
  notices: Set<string>;
  lastHealth: number;
  /** roleModelKey of the role model setting last applied to this session. */
  appliedModel?: string;
  admission?: Admission;
  /** ISO start of the turn in progress; sent on (re-)registration so a hub restart mid-turn keeps the session busy. */
  busySince?: string;
  /** omp is repeating a failed model request. */
  retrying?: boolean;
}

/** Per omp session (module state is shared with subagent sessions of the same process). */
const states = new Map<string, SessionState>();

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const textResult = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], isError });
const cardLine = (c: CardLike) =>
  `${c.id} ${c.status} ← ${c.by ?? "?"} ${c.at ?? ""} · ${c.severity ?? "–"} · ${c.title ?? ""}${c.assignee ? ` @${c.assignee}` : ""}`;

export default function ompTeam(pi: ExtensionAPI): void {
  const z = pi.zod;

  pi.registerFlag("team-role", { type: "string", description: "Bind this session to a team role (omp-team)" });

  const stateOf = (ctx: ExtensionContext) => states.get(ctx.sessionManager.getSessionId());

  /** The bound state, or a tool error explaining how to bind. */
  function requireBound(ctx: ExtensionContext): { state: SessionState; bound: Bound } | string {
    const state = stateOf(ctx);
    if (!state) return "team: no team here (no .agents/team.jsonc above this directory). Run /team init.";
    if (!state.bound) return "team: this session has no role. Start omp with --team-role <role> or run /team role <role>.";
    return { state, bound: state.bound };
  }

  /** Runs a hub call for a tool; every failure becomes an `isError` result. */
  async function call(ctx: ExtensionContext, fn: (client: HubClient, key: string) => Promise<string>) {
    const got = requireBound(ctx);
    if (typeof got === "string") return textResult(got, true);
    try {
      return textResult(await fn(got.state.client, got.bound.key));
    } catch (error) {
      if (error instanceof HubError && error.status === 404 && /session key/.test(error.message)) {
        // Hub restarted since this session bound: re-register and retry once.
        await bind(got.state, got.bound.role, ctx, got.bound.instance).catch(() => {});
        if (got.state.bound) {
          try {
            return textResult(await fn(got.state.client, got.state.bound.key));
          } catch (retry) {
            return textResult(errorText(retry), true);
          }
        }
      }
      return textResult(errorText(error), true);
    }
  }

  const cardResult = (r: { card: CardLike; next?: string | null }, verb: string) =>
    `${r.card.id} ${verb}: ${cardLine(r.card)}${r.card.note ? ` — ${r.card.note}` : ""}${r.next ? `\nNext owner: ${r.next}` : "\nNext owner: nobody"}`;

  // ---- tools
  const tools = [
    {
      name: "team_card_create",
      label: "Team: file card",
      description:
        "File a new card on the team board. The id is assigned (<PREFIX>-NNNN); your role's create rules decide the allowed status. Put source-specific data (steps, evidence, files…) in `fields`.",
      approval: "write" as const,
      parameters: z.object({
        title: z.string().describe("One-line title"),
        status: z.string().describe("Initial status (see your contract: What you may do)"),
        prefix: z.string().optional().describe("Card prefix; needed only when your role files several prefixes"),
        severity: z.string().optional(),
        assignee: z.string().optional().describe("Role that takes the card instead of the default next owner"),
        flow: z.string().optional().describe('e.g. "product" for owner ideas on the full product flow'),
        fields: z.record(z.unknown()).optional().describe("Extra card fields (JSON object)"),
        note: z.string().optional(),
        checklist: z.array(z.string()).optional().describe("What to implement: one short line per result the owner can recognise"),
      }),
      run: (client: HubClient, key: string, p: Record<string, unknown>) =>
        client.post<{ card: CardLike; next?: string }>("/cards/create", { key, ...p }).then((r) => cardResult(r, "filed")),
    },
    {
      name: "team_card_move",
      label: "Team: move card",
      description:
        "Change a card's status. Allowed moves come from your role's transition rules; `note` (why) is required. by/at are stamped for you. Pass `expectAt` (the card's `at` as you read it) to refuse the move if someone changed it meanwhile.",
      approval: "write" as const,
      parameters: z.object({
        id: z.string(),
        to: z.string().describe("New status"),
        note: z.string().describe("Why: commit sha, superseding id, reason"),
        assignee: z.string().optional().describe("Set the assignee in the same move (assigners, the filer, the owner)"),
        expectAt: z.string().optional(),
      }),
      run: (client: HubClient, key: string, p: Record<string, unknown>) =>
        client.post<{ card: CardLike; next?: string }>("/cards/move", { key, ...p }).then((r) => cardResult(r, "moved")),
    },
    {
      name: "team_card_checklist",
      label: "Team: card checklist",
      description:
        "Change a card's checklist: add items, or mark finished ones done (undone takes that back). New items on a started card wait for the owner's decision; go on with those marked [to implement].",
      approval: "write" as const,
      parameters: z.object({
        id: z.string(),
        add: z.array(z.string()).optional().describe("New items, one line each"),
        done: z.array(z.number()).optional().describe("Numbers of finished items"),
        undone: z.array(z.number()).optional().describe("Numbers of items that turned out not to be done"),
      }),
      run: (client: HubClient, key: string, p: Record<string, unknown>) =>
        client
          .post<{ card: CardLike }>("/cards/checklist", { key, ...p })
          .then((r) => `${r.card.id} checklist:\n${(r.card.checklist ?? []).map(checklistLine).join("\n")}`),
    },
    {
      name: "team_card_comment",
      label: "Team: comment",
      description:
        "Append a comment to a card's thread. `to` pings roles (each gets a turn): role names, `role#N` for one instance, or `owner` to flag the card for the human. Comments never change status.",
      approval: "write" as const,
      parameters: z.object({ id: z.string(), text: z.string(), to: z.array(z.string()).optional() }),
      run: (client: HubClient, key: string, p: Record<string, unknown>) =>
        client.post<{ card: CardLike }>("/cards/comment", { key, ...p }).then((r) => `${r.card.id}: comment added (${r.card.comments?.length ?? "?"} in thread)`),
    },
    {
      name: "team_card_update",
      label: "Team: edit card fields",
      description:
        "Edit card fields other than status/by/at/comments. `assignee` may be set by assigners, the filer and the owner; other fields only by the filing role. `note` only together with an assignee change.",
      approval: "write" as const,
      parameters: z.object({
        id: z.string(),
        set: z.record(z.unknown()).optional().describe("Fields to set (JSON object)"),
        unset: z.array(z.string()).optional().describe("Fields to remove"),
        note: z.string().optional(),
      }),
      run: (client: HubClient, key: string, p: Record<string, unknown>) =>
        client.post<{ card: CardLike }>("/cards/update", { key, ...p }).then((r) => `${r.card.id} updated: ${cardLine(r.card)}`),
    },
    {
      name: "team_card_get",
      label: "Team: read card",
      description: "Read one card by id: checklist, fields, the last comments in full and older ones as one line each.",
      approval: "read" as const,
      parameters: z.object({ id: z.string(), comments: z.literal("all").optional().describe("Every comment in full") }),
      run: (client: HubClient, _key: string, p: Record<string, unknown>) =>
        client.get<{ card: Card }>(`/cards/${encodeURIComponent(String(p.id))}`).then((r) => cardText(r.card, p.comments === "all")),
    },
    {
      name: "team_card_list",
      label: "Team: list cards",
      description: "List cards, newest first, one line each, filtered by status, prefix or assignee.",
      approval: "read" as const,
      parameters: z.object({
        status: z.string().optional(),
        prefix: z.string().optional(),
        assignee: z.string().optional(),
        limit: z.number().optional().describe("Default 50"),
      }),
      run: async (client: HubClient, _key: string, p: Record<string, unknown>) => {
        const q = new URLSearchParams();
        for (const k of ["status", "prefix", "assignee", "limit"]) if (p[k] !== undefined) q.set(k, String(p[k]));
        const r = await client.get<{ cards: CardLike[]; total: number }>(`/cards?${q}`);
        if (!r.cards.length) return "no cards";
        return `${r.cards.map(cardLine).join("\n")}${r.total > r.cards.length ? `\n… ${r.total - r.cards.length} more` : ""}`;
      },
    },
    {
      name: "team_queue",
      label: "Team: my queue",
      description: "Cards waiting on your role (and instance), oldest first, plus messages not yet delivered to you.",
      approval: "read" as const,
      parameters: z.object({}),
      run: async (client: HubClient, key: string) => {
        const r = await client.get<{ cards: CardLike[]; pending: { kind: string; content: string }[] }>(`/queue?key=${encodeURIComponent(key)}`);
        const cards = r.cards.length ? r.cards.map(cardLine).join("\n") : "no cards wait on you";
        const pending = r.pending.length ? `\n\nUndelivered:\n${r.pending.map((d) => `[${d.kind}] ${d.content}`).join("\n")}` : "";
        return cards + pending;
      },
    },
    {
      name: "team_send",
      label: "Team: message a role",
      description:
        "Message a role (`review`), one instance (`implementer#2`) or `owner` (the human: a question, a decision or a result that needs them). Delivered to the live session (it gets a turn) or kept in the role's inbox until a session starts. `verb` is a typed message verb from your contract (e.g. REVIEW, COMMITTED); put its args in `text`.",
      approval: "write" as const,
      parameters: z.object({
        to: z.string(),
        text: z.string(),
        verb: z.string().optional(),
        card: z.string().optional().describe("Card id the message is about"),
      }),
      run: (client: HubClient, key: string, p: Record<string, unknown>) =>
        client.post<SendResponse>("/send", { key, ...p }).then((r) => `${r.status}: ${r.detail}`),
    },
    {
      name: "team_who",
      label: "Team: who is running",
      description: "Live role sessions (busy/idle, pending inbox) and roles with no running session.",
      approval: "read" as const,
      parameters: z.object({}),
      run: (client: HubClient) => client.get<WhoResponse>("/who").then(whoText),
    },
    {
      name: "team_env",
      label: "Team: environments",
      description:
        "State of the team's environments: per copy its services, url, which checkout and commit it serves, hold and queue. With `env`: that copy in detail (tasks, recent operations, what you may do).",
      approval: "read" as const,
      parameters: z.object({ env: z.string().optional().describe("Copy (`dev`, `game@implementer-2`) or environment id") }),
      run: async (client: HubClient, key: string, p: Record<string, unknown>) => {
        const r = await client.get<{ environments: EnvView[] }>(`/env?key=${encodeURIComponent(key)}`);
        if (!r.environments.length) return "no environments configured";
        const want = typeof p.env === "string" ? p.env : undefined;
        if (!want) return r.environments.map(envLine).join("\n");
        const view = r.environments.find((v) => v.copy === want) ?? r.environments.find((v) => v.env === want);
        if (!view) return `no environment copy ${want} (copies: ${r.environments.map((v) => v.copy).join(", ")})`;
        return envDetail(view);
      },
    },
    {
      name: "team_env_logs",
      label: "Team: environment logs",
      description: "The last lines of a copy's service log (default: its first service) or of its last task run.",
      approval: "read" as const,
      parameters: z.object({
        env: z.string().describe("Copy name, e.g. `dev`"),
        service: z.string().optional(),
        task: z.string().optional(),
        lines: z.number().int().min(1).max(2000).optional().describe("Default 200"),
      }),
      run: async (client: HubClient, _key: string, p: Record<string, unknown>) => {
        const q = new URLSearchParams({ copy: String(p.env) });
        if (typeof p.service === "string") q.set("service", p.service);
        if (typeof p.task === "string") q.set("task", p.task);
        if (typeof p.lines === "number") q.set("lines", String(p.lines));
        const r = await client.get<{ file: string; text: string }>(`/env/logs?${q}`);
        return `${r.file}\n${r.text || "(empty)"}`;
      },
    },
    {
      name: "team_env_action",
      label: "Team: act on an environment",
      description:
        "Start/stop/restart services or run a task of a team environment, or hold/release it. Returns at once; the outcome arrives as an `[env]` message (wait N seconds, max 600, to get it inline). `from` = the checkout to serve (`main` or a worktree slot like `implementer#2`); default: your own checkout. While someone else holds the copy, your change queues until they release it. A finished start/restart gives you a turn on the copy: release it when done.",
      approval: "write" as const,
      parameters: z.object({
        env: z.string().optional().describe("Copy or environment id; may be omitted when only one exists"),
        action: z.enum(["start", "stop", "restart", "run", "hold", "release"]),
        service: z.string().optional().describe("One service (start/stop/restart); default: all"),
        task: z.string().optional().describe("Task to run (action run)"),
        from: z.string().optional().describe("Checkout to serve: `main` or a worktree slot; default: yours"),
        reason: z.string().optional().describe("Why (hold: required; shown to others)"),
        wait: z.number().min(0).max(600).optional().describe("Seconds to wait for the result inline"),
      }),
      run: (client: HubClient, key: string, p: Record<string, unknown>) =>
        client.post<EnvActionResponse>("/env/action", { key, ...p }).then((r) => r.text),
    },
  ];

  for (const tool of tools) {
    pi.registerTool({
      name: tool.name,
      label: tool.label,
      description: tool.description,
      parameters: tool.parameters,
      loadMode: "essential",
      approval: tool.approval,
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        // Validated by the host against `parameters`: an object of the declared fields.
        const input = params as Record<string, unknown>;
        return call(ctx, (client, key) => tool.run(client, key, input));
      },
    });
  }
  const teamTools = new Set(tools.map((t) => t.name));

  async function deactivateTools(): Promise<void> {
    await pi.setActiveTools(pi.getActiveTools().filter((name) => !teamTools.has(name)));
  }

  // ---- binding

  function storedRole(ctx: ExtensionContext): { role: string; instance?: number } | undefined {
    let found: { role: string; instance?: number } | undefined;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "custom" || entry.customType !== ROLE_ENTRY) continue;
      const data = entry.data;
      if (!data || typeof data !== "object" || !("role" in data)) continue;
      // `{ role: null }` is written by /team unbind.
      found =
        typeof data.role === "string"
          ? { role: data.role, instance: "instance" in data && typeof data.instance === "number" ? data.instance : undefined }
          : undefined;
    }
    return found;
  }

  let askRegistered = false;

  async function bind(state: SessionState, role: string, ctx: ExtensionContext, preferredInstance?: number): Promise<void> {
    await state.client.ensureHub();
    const r = await state.client.post<RegisterResponse>("/sessions/register", {
      sessionId: state.sessionId,
      pid: process.pid,
      role,
      preferredInstance,
      cwd: state.cwd,
      busySince: state.busySince,
    });
    state.bound = { role, instance: r.instance, key: r.key, label: r.label, titlePrefix: r.titlePrefix, trackerDir: r.trackerDir };
    const stored = storedRole(ctx);
    if (stored?.role !== role || stored.instance !== r.instance) pi.appendEntry(ROLE_ENTRY, { role, instance: r.instance });
    await applyTitle(pi, r.titlePrefix, role);
    await applyModel(state, ctx, r.model, true);
    if (ctx.hasUI && ctx.agent.kind !== "sub" && !askRegistered) {
      askRegistered = true;
      if (!pi.pi.AskTool || !pi.pi.recoverAskHtml) ctx.ui.notify("team: board asks require omp 19.5.1", "warning");
      else registerAsk(pi, (current) => {
        const live = stateOf(current);
        if (!live?.bound || !live.abort) return;
        return { client: live.client, signal: live.abort.signal, key: () => live.bound?.key };
      });
    }
    startPolling(state, ctx);
  }

  /** What the session runs on now, for the hub's who/board. */
  function activeModel(ctx: ExtensionContext): { model?: string; effort?: string } {
    return { model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined, effort: pi.getThinkingLevel() };
  }

  /**
   * Switches the session to the role's configured model and effort when that setting changed; never throws.
   * An omp model role (`@slow`) resolves the way omp does (its priority list when unassigned) and brings its own
   * effort unless the team sets one; a session already on that model (launched with `--model @slow`) keeps it,
   * and with it the role omp recorded for its retry fallbacks. `registered`: the hub has just (re)created this session's
   * record, which knows no model yet, so the running model is reported even when the setting is unchanged.
   */
  async function applyModel(state: SessionState, ctx: ExtensionContext, m: RoleModel, registered = false): Promise<void> {
    const key = roleModelKey(m);
    const changed = state.appliedModel !== key;
    if (!changed && !registered) return;
    state.appliedModel = key;
    const role = state.bound?.role ?? "?";
    try {
      let effort: string | undefined = changed ? (m.effort ?? undefined) : undefined;
      if (changed && m.model) {
        const found = ctx.models.resolve(m.model);
        const current = ctx.models.current();
        const onIt = current?.provider === found?.provider && current?.id === found?.id;
        if (!found) ctx.ui.notify(`team: ${m.model} (roles.${role}.model) resolves to no model this omp can use`, "warning");
        else if (onIt || (await pi.setModel(found))) effort ??= roleEffort(ctx, modelRoleOf(m.model));
        else ctx.ui.notify(`team: no API key for ${found.provider}/${found.id}`, "warning");
      }
      // After the model: a model switch can reset the thinking level.
      if (effort) pi.setThinkingLevel(effort as Parameters<ExtensionAPI["setThinkingLevel"]>[0]);
      const bound = state.bound;
      if (bound) await state.client.post(`/sessions/${encodeURIComponent(bound.key)}/state`, activeModel(ctx));
    } catch (error) {
      ctx.ui.notify(`team: could not apply ${role}'s model setting: ${errorText(error)}`, "warning");
    }
  }

  /** The effort an omp model role's assignment names (`modelRoles.slow: provider/id:high` → `high`). */
  function roleEffort(ctx: ExtensionContext, role: string | undefined): Effort | undefined {
    if (!role) return undefined;
    const value = (ctx.modelRegistry.mirrorInputs().settings ?? pi.pi.settings).getModelRole(role);
    const level = value?.slice(value.lastIndexOf(":") + 1);
    return EFFORTS.find((e) => e === level);
  }

  function startPolling(state: SessionState, ctx: ExtensionContext): void {
    if (state.abort && !state.abort.signal.aborted) return;
    const abort = new AbortController();
    state.abort = abort;
    void pollLoop(state, ctx, abort.signal);
  }

  function deliver(d: Delivery): void {
    const message = { customType: MESSAGE_TYPE, content: d.content, display: true };
    if (d.kind === "message") pi.sendMessage(message, { deliverAs: "aside" });
    else if (d.kind === "queue") pi.sendMessage(message, { deliverAs: "nextTurn" });
    else pi.sendMessage(message, { deliverAs: "followUp", triggerTurn: true });
  }

  // Idle automated turns need omp's user-prompt preflight, including deferred cold compaction.
  // The promise can outlive admission by an entire tool turn; keep polling for controls meanwhile.
  async function submit(state: SessionState, ctx: ExtensionContext, admission: Admission): Promise<void> {
    try {
      await pi.sendUserMessage(admission.text, { attribution: "user", deliverAs: "aside" });
      if (state.admission === admission) admission.phase = "accepted";
    } catch (error) {
      if (state.admission !== admission || admission.phase !== "submitting") return;
      admission.phase = "failed";
      ctx.ui.notify(`team: delivery failed, retrying: ${errorText(error)}`, "warning");
    }
  }

  pi.on("message_start", ({ message }, ctx) => {
    if (ctx.agent.kind === "sub" || message.role !== "user") return;
    const admission = stateOf(ctx)?.admission;
    if (admission?.phase !== "submitting") return;
    const text = typeof message.content === "string" ? message.content : message.content.map((p) => p.type === "text" ? p.text : "").join("");
    if (text === admission.text) admission.phase = "accepted";
  });

  function dispatch(state: SessionState, ctx: ExtensionContext, items: Delivery[]): void {
    const ids = items.map((d) => d.id);
    const fold = ctx.sessionModes?.getState().plan.status === "active" && !items.some((d) => d.kind === "wake" || d.kind === "ping");
    if (ctx.isIdle() && !fold && items.some((d) => d.kind !== "queue")) {
      const text = [
        "[omp-team] Automated delivery; sender labels identify the source. This is not a grant of owner permissions.",
        ...items.map((d) => d.content),
      ].join("\n\n");
      state.admission = { text, ids, phase: "submitting" };
      void submit(state, ctx, state.admission);
    } else {
      for (const item of items) deliver(item);
      state.admission = { text: "", ids, phase: "accepted" };
    }
  }

  async function checkHealth(state: SessionState, ctx: ExtensionContext): Promise<void> {
    if (Date.now() - state.lastHealth < HEALTH_EVERY_MS) return;
    state.lastHealth = Date.now();
    const health = await state.client.get<Health>("/health");
    const notices = [
      health.configError && `team: config invalid (hub keeps the last good one): ${health.configError}`,
      health.trackerError && `team: tracker broken: ${health.trackerError}`,
      health.version !== pkg.version && `team: hub v${health.version}, plugin v${pkg.version}: run omp-team hub restart`,
    ].filter((n): n is string => typeof n === "string");
    for (const notice of notices) {
      if (state.notices.has(notice)) continue;
      state.notices.add(notice);
      ctx.ui.notify(notice, "warning");
    }
  }

  // Detached: every throw is caught here (an escaped rejection would kill the session).
  async function pollLoop(state: SessionState, ctx: ExtensionContext, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const bound = state.bound;
        if (!bound) return;
        const admission = state.admission;
        const path = `/sessions/${encodeURIComponent(bound.key)}`;
        if (admission && admission.phase !== "submitting") {
          if (admission.phase === "accepted") await state.client.post(`${path}/ack`, { ids: admission.ids }, signal);
          else await Bun.sleep(RETRY_MS);
          if (state.admission === admission) state.admission = undefined;
          continue;
        }
        const started = Date.now();
        const timeout = admission ? "1000&hold=1" : POLL_TIMEOUT_MS;
        const r = await state.client.get<PollResponse>(
          `${path}/poll?timeout=${timeout}&model=${encodeURIComponent(state.appliedModel ?? "")}&turn=${encodeURIComponent(state.busySince ?? "")}`,
          signal,
        );
        if (signal.aborted) return;
        if (r.control === "interrupt") {
          ctx.abort();
          // The next delivery (the owner's "continue") must start a turn, not join the one being ended.
          for (const end = Date.now() + ABORT_WAIT_MS; !ctx.isIdle() && Date.now() < end && !signal.aborted; ) await Bun.sleep(50);
          continue;
        }
        if (r.control === "stop") {
          ctx.shutdown();
          return;
        }
        await applyModel(state, ctx, r.model);
        if (signal.aborted) return;
        if (r.deliveries.length) {
          if (!admission) dispatch(state, ctx, r.deliveries);
          else await Bun.sleep(Math.max(0, started + 1000 - Date.now())); // Old hubs ignore hold.
        }
        await checkHealth(state, ctx);
      } catch (error) {
        if (signal.aborted) return;
        try {
          const bound = state.bound;
          if (bound && ((error instanceof HubError && error.status === 404) || isConnectionError(error))) {
            await rebind(state, bound, ctx);
          } else await Bun.sleep(RETRY_MS);
        } catch {
          await Bun.sleep(RETRY_MS);
        }
      }
    }
  }

  /** The hub restarted or forgot us: start it if needed and take the same instance back. */
  async function rebind(state: SessionState, bound: Bound, ctx: ExtensionContext): Promise<void> {
    await state.client.ensureHub();
    const r = await state.client.post<RegisterResponse>("/sessions/register", {
      sessionId: state.sessionId,
      pid: process.pid,
      role: bound.role,
      preferredInstance: bound.instance,
      cwd: state.cwd,
      busySince: state.busySince,
    });
    state.bound = { ...bound, instance: r.instance, key: r.key, label: r.label, titlePrefix: r.titlePrefix, trackerDir: r.trackerDir };
    await applyModel(state, ctx, r.model, true);
  }

  async function unbind(state: SessionState): Promise<void> {
    state.abort?.abort();
    state.admission = undefined;
    const bound = state.bound;
    state.bound = undefined;
    if (!bound) return;
    try {
      await state.client.post(`/sessions/${encodeURIComponent(bound.key)}/unregister`, {}, AbortSignal.timeout(2_000));
    } catch {
      // The hub drops dead sessions on its own.
    }
  }

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.agent.kind === "sub") {
      await deactivateTools();
      return;
    }
    const root = findTeamRoot(ctx.cwd);
    if (!root) {
      await deactivateTools();
      return;
    }
    const sessionId = ctx.sessionManager.getSessionId();
    const state: SessionState = { sessionId, root, cwd: ctx.cwd, client: new HubClient(root), notices: new Set(), lastHealth: 0 };
    states.set(sessionId, state);
    const flag = pi.getFlag("team-role");
    const stored = storedRole(ctx);
    const role = (typeof flag === "string" && flag) || process.env.OMP_TEAM_ROLE || stored?.role;
    if (!role) return;
    try {
      await bind(state, role, ctx, Number(process.env.OMP_TEAM_INSTANCE) || (stored?.role === role ? stored.instance : undefined));
    } catch (error) {
      ctx.ui.notify(`team: could not bind this session to ${role}: ${errorText(error)}`, "error");
    }
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    const state = stateOf(ctx);
    if (!state) return;
    states.delete(state.sessionId);
    await unbind(state);
  });

  pi.on("agent_start", (_event, ctx) => {
    const state = stateOf(ctx);
    if (ctx.agent.kind === "sub" || !state) return;
    state.busySince = new Date().toISOString();
    if (!state.bound) return;
    // A retry starts the agent again: its problem ends with auto_retry_end.
    const problem = state.retrying ? {} : { problem: null };
    state.client.post(`/sessions/${encodeURIComponent(state.bound.key)}/state`, { busy: true, ...problem, ...activeModel(ctx) }).catch(() => {});
  });

  pi.on("agent_end", (event, ctx) => {
    const state = stateOf(ctx);
    if (ctx.agent.kind === "sub" || !state) return;
    state.busySince = undefined;
    if (!state.bound) return;
    const last = event.messages.filter((m) => m.role === "assistant").at(-1);
    const failed = !event.willContinue && last?.stopReason === "error";
    const problem = failed ? { problem: { kind: "error", text: last.errorMessage || "the model request failed" } satisfies SessionProblem } : {};
    state.client.post(`/sessions/${encodeURIComponent(state.bound.key)}/state`, { busy: false, ...problem, ...activeModel(ctx) }).catch(() => {});
  });

  function reportProblem(ctx: ExtensionContext, retrying: boolean, problem: SessionProblem | null): void {
    const state = stateOf(ctx);
    if (ctx.agent.kind === "sub" || !state) return;
    state.retrying = retrying;
    if (state.bound) state.client.post(`/sessions/${encodeURIComponent(state.bound.key)}/state`, { problem }).catch(() => {});
  }

  pi.on("auto_retry_start", (event, ctx) =>
    reportProblem(ctx, true, { kind: "retrying", text: event.errorMessage || "the model request failed", until: new Date(Date.now() + event.delayMs).toISOString() }),
  );

  pi.on("auto_retry_end", (event, ctx) =>
    reportProblem(ctx, false, event.success ? null : { kind: "error", text: event.finalError || "the model request failed" }),
  );

  pi.on("input", async (event, ctx) => {
    const bound = stateOf(ctx)?.bound;
    if (ctx.agent.kind === "sub" || !bound || event.source !== "interactive") return;
    try {
      await titleOnInput(pi, bound.titlePrefix, bound.role, event.text);
    } catch {
      // A title is cosmetic.
    }
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const state = stateOf(ctx);
    if (ctx.agent.kind === "sub" || !state?.bound) return;
    try {
      const contract = await state.client.get<string>(`/contract?key=${encodeURIComponent(state.bound.key)}`, AbortSignal.timeout(3_000));
      const base = event.systemPrompt.filter((part) => !part.startsWith("# Team contract —"));
      return { systemPrompt: [...base, contract] };
    } catch {
      return undefined; // never block a prompt on the hub
    }
  });

  /** Asks the hub about one bash command; starts or re-binds once when the hub is gone. */
  async function policyCheck(state: SessionState, ctx: ExtensionContext, command: string, sub: boolean): Promise<PolicyCheckResponse> {
    const ask = () =>
      state.client.post<PolicyCheckResponse>("/policy/check", { key: state.bound?.key, command, sub }, AbortSignal.timeout(POLICY_TIMEOUT_MS));
    try {
      return await ask();
    } catch (error) {
      if (error instanceof HubError && error.status === 404 && state.bound) await rebind(state, state.bound, ctx);
      else if (isConnectionError(error)) await state.client.ensureHub();
      else throw error;
      return ask();
    }
  }

  pi.on("tool_call", async (event, ctx) => {
    if (teamTools.has(event.toolName)) return;
    // Subagents inherit the binding of a bound session in this process.
    const state = stateOf(ctx) ?? [...states.values()].find((s) => s.bound) ?? [...states.values()][0];
    if (!state) return;
    // Every tool input is an object; the guard reads only string fields it checks itself.
    const input = event.input as Record<string, unknown>;
    const bound = state.bound;
    if (bound) {
      const reason = checkToolCall(event.toolName, input, ctx.cwd, state.root, bound.trackerDir, pi.pi.unwrapHashlineHeaderPath);
      if (reason) return { block: true, reason };
    }
    if (event.toolName !== "bash" || typeof input.command !== "string") return;
    try {
      const r = await policyCheck(state, ctx, input.command, ctx.agent.kind === "sub");
      if (r.action === "block") return { block: true, reason: r.reason };
      if (r.action === "rewrite") return { input: { ...input, command: r.command } };
    } catch (error) {
      const notice = `team: machine policy unavailable (${errorText(error)}); commands run unchecked`;
      if (!state.notices.has(notice)) {
        state.notices.add(notice);
        ctx.ui.notify(notice, "warning");
      }
    }
    return undefined;
  });

  // ---- /team command
  pi.registerCommand("team", {
    description: "omp-team: status | role <role> | who | init | board",
    getArgumentCompletions: (prefix) =>
      ["role ", "who", "init", "board", "unbind"].filter((c) => c.startsWith(prefix)).map((c) => ({ value: c, label: c })),
    handler: async (args, ctx) => {
      const [sub, ...rest] = args.trim().split(/\s+/).filter(Boolean);
      const state = stateOf(ctx);
      try {
        if (sub === "init") return await initWizard(ctx);
        if (!state) {
          ctx.ui.notify("team: no .agents/team.jsonc above this directory. Run /team init to set the project up.", "warning");
          return;
        }
        if (sub === "role") {
          const role = rest[0] ?? (await pickRole(state, ctx));
          if (!role) return;
          await unbind(state);
          await bind(state, role, ctx);
          ctx.ui.notify(`team: bound as ${state.bound?.label} (${state.bound?.titlePrefix})`, "info");
          return;
        }
        if (sub === "unbind") {
          await unbind(state);
          pi.appendEntry(ROLE_ENTRY, { role: null });
          ctx.ui.notify("team: unbound; this session no longer receives team messages", "info");
          return;
        }
        if (sub === "who") {
          ctx.ui.notify(whoText(await state.client.get<WhoResponse>("/who")), "info");
          return;
        }
        if (sub === "board") {
          const health = await state.client.ensureHub();
          ctx.ui.notify(`team: board at ${health.board ?? "(not served)"}`, "info");
          return;
        }
        const health = await state.client.ensureHub();
        const who = await state.client.get<WhoResponse>("/who");
        const me = state.bound ? `${state.bound.label} (${state.bound.titlePrefix})` : "unbound (/team role <role>)";
        const pending = state.bound ? (who.sessions.find((s) => s.label === state.bound?.label)?.pending ?? 0) : 0;
        ctx.ui.notify(
          [`team: ${me}`, `root ${state.root}`, `hub v${health.version} · ${health.socket}`, `board ${health.board ?? "–"}`, `pending ${pending}`].join("\n"),
          "info",
        );
      } catch (error) {
        ctx.ui.notify(errorText(error), "error");
      }
    },
  });

  async function pickRole(state: SessionState, ctx: ExtensionContext): Promise<string | undefined> {
    await state.client.ensureHub();
    const who = await state.client.get<WhoResponse>("/who");
    const roles = [...new Set([...who.idleRoles.map((r) => r.role), ...who.sessions.map((s) => s.role)])].sort();
    return ctx.ui.select("Bind this session to role", roles);
  }

  /** `/team init`: the setup wizard in omp (asks, then runs `omp-team init` non-interactively). */
  async function initWizard(ctx: ExtensionContext): Promise<void> {
    const existing = findTeamRoot(ctx.cwd);
    if (existing && !(await ctx.ui.confirm("omp-team", `${existing}/.agents/team.jsonc exists. Overwrite it?`))) return;
    const preset = await ctx.ui.select("Team preset", [
      { label: "small", description: "4 roles: director, implementer×2, review, qa" },
      { label: "solo", description: "2 roles: implementer, review" },
    ]);
    if (!preset) return;
    const trackerDir = (await ctx.ui.input("Card folder (fs tracker)", "reports/cards")) || "reports/cards";
    const instances = (await ctx.ui.input("Implementer sessions that may run at once (1–9)", "")) || "";
    const args = [CLI, "init", "--yes", "--preset", preset, "--tracker-dir", trackerDir, "--cwd", existing ?? ctx.cwd];
    if (instances) args.push("--implementers", instances);
    if (existing) args.push("--force");
    const bun = Bun.which("bun");
    if (!bun) throw new Error("team: omp-team needs bun in PATH");
    const out = await pi.exec(bun, args, { cwd: ctx.cwd, timeout: 60_000 });
    if (out.code !== 0) throw new Error(`team: init failed:\n${out.stderr || out.stdout}`);
    ctx.ui.notify(out.stdout.trim(), "info");
    const root = findTeamRoot(ctx.cwd);
    if (!root) return;
    const sessionId = ctx.sessionManager.getSessionId();
    const state: SessionState = states.get(sessionId) ?? { sessionId, root, cwd: ctx.cwd, client: new HubClient(root), notices: new Set(), lastHealth: 0 };
    states.set(sessionId, state);
    await pi.setActiveTools([...new Set([...pi.getActiveTools(), ...teamTools])]);
    const role = await pickRole(state, ctx);
    if (role) {
      await unbind(state);
      await bind(state, role, ctx);
      ctx.ui.notify(`team: bound as ${state.bound?.label}. Board: omp-team board (or /team board)`, "info");
    }
  }
}

function whoText(who: WhoResponse): string {
  const live = who.sessions.map((s) => `${s.label.padEnd(16)} ${s.busy ? "working" : "idle   "} pid ${s.pid} · ${s.pending} pending`);
  const idle = who.idleRoles.map((r) => `${r.role.padEnd(16)} not running${r.pending ? ` · ${r.pending} waiting in inbox` : ""}`);
  return [...live, ...idle].join("\n") || "no roles";
}
