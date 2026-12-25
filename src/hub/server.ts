// HTTP surface of the machine hub. The unix socket serves the agents and the CLI (actor = the session key; the project
// is named by the x-omp-team-root header); the loopback TCP listener serves the owner's board API (actor = owner),
// guarded against DNS rebinding and cross-site writes. Every other GET is the board page: the React app in
// src/board/client/, built in memory by board-bundle.ts.
import { join } from "node:path";
import { ENV_ACTIONS, type EnvAction, type EnvRequest } from "../env/types.ts";
import { CONFIG_FILE } from "../shared/paths.ts";
import { CONFIG_HEADER, ROOT_HEADER, type SessionProblem } from "../shared/protocol.ts";
import type { Daemon } from "./daemon.ts";
import { HttpError } from "./errors.ts";
import type { ChecklistChange } from "../workflow/engine.ts";
import { type Hub, OWNER_ACTOR, toHttpError } from "./hub.ts";
import { sources } from "./sources.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

async function body(req: Request): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = await req.json();
  } catch {
    throw new HttpError(400, "team: body is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new HttpError(400, "team: body must be a JSON object");
  return value as Record<string, unknown>;
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v) throw new HttpError(400, `team: ${name} is required`);
  return v;
};
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const optRecord = (v: unknown, name: string): Record<string, unknown> | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, `team: ${name} must be a JSON object`);
  return v as Record<string, unknown>;
};

/** The checklist change in a request body; the engine checks who may do what. */
function checklistChange(b: Record<string, unknown>): ChecklistChange {
  const ids = (name: string): number[] | undefined => {
    const v = b[name];
    if (v === undefined || v === null) return undefined;
    if (!Array.isArray(v) || !v.every((x) => Number.isInteger(x))) throw new HttpError(400, `team: ${name} must be an array of item numbers`);
    return v as number[];
  };
  const edit = b.edit ?? [];
  if (!Array.isArray(edit)) throw new HttpError(400, "team: edit must be an array of {id, text}");
  return {
    add: optStrings(b.add, "add"),
    done: ids("done"),
    undone: ids("undone"),
    todo: ids("todo"),
    untodo: ids("untodo"),
    remove: ids("remove"),
    edit: edit.map((e: unknown) => {
      const item = optRecord(e, "edit") ?? {};
      if (!Number.isInteger(item.id)) throw new HttpError(400, "team: edit needs the item's id");
      return { id: item.id as number, text: str(item.text, "text") };
    }),
  };
}

const optInstance = (v: unknown): number | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "number") throw new HttpError(400, "team: instance must be a number");
  return v;
};
const optStrings = (v: unknown, name: string): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new HttpError(400, `team: ${name} must be an array of strings`);
  return v as string[];
};

function envRequest(b: Record<string, unknown>): EnvRequest {
  const action = b.action;
  if (typeof action !== "string" || !ENV_ACTIONS.includes(action as EnvAction)) throw new HttpError(400, `team: action must be one of ${ENV_ACTIONS.join(", ")}`);
  return { env: optStr(b.env), action: action as EnvAction, service: optStr(b.service), task: optStr(b.task), from: optStr(b.from), reason: optStr(b.reason) };
}

function sessionProblem(v: unknown): SessionProblem | undefined {
  const p = optRecord(v, "problem");
  if (!p) return undefined;
  if (p.kind !== "retrying" && p.kind !== "error") throw new HttpError(400, "team: problem.kind must be retrying or error");
  return { kind: p.kind, text: str(p.text, "problem.text"), until: optStr(p.until) };
}

const optNumber = (v: string | null): number | undefined => (v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);

const envWait = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function envLogsQuery(q: URLSearchParams) {
  const lines = Number(q.get("lines") ?? 200);
  return { service: q.get("service") ?? undefined, task: q.get("task") ?? undefined, lines: Number.isFinite(lines) ? lines : 200 };
}

async function cardOp(hub: Hub, op: string, b: Record<string, unknown>, actor: { role: string; instance: number }) {
  switch (op) {
    case "create":
      return hub.createCard(actor, {
        prefix: optStr(b.prefix),
        title: str(b.title, "title"),
        status: str(b.status, "status"),
        severity: optStr(b.severity),
        assignee: optStr(b.assignee),
        flow: optStr(b.flow),
        fields: optRecord(b.fields, "fields"),
        note: optStr(b.note),
        checklist: optStrings(b.checklist, "checklist"),
      });
    case "checklist":
      return hub.checklistCard(actor, str(b.id, "id"), checklistChange(b));
    case "move":
      return hub.moveCard(actor, {
        id: str(b.id, "id"),
        to: str(b.to, "to"),
        note: typeof b.note === "string" ? b.note : "",
        assignee: b.assignee === null ? null : optStr(b.assignee),
        expectAt: optStr(b.expectAt),
      });
    case "comment":
      return hub.commentCard(actor, str(b.id, "id"), str(b.text, "text"), optStrings(b.to, "to"));
    case "update":
      return hub.updateCard(actor, str(b.id, "id"), optRecord(b.set, "set"), optStrings(b.unset, "unset"), optStr(b.note), optStr(b.expectAt));
  }
  throw new HttpError(404, "team: not found");
}

/** The machine hub's socket: its own routes (`/hub/…`), else the project the root header names (opened on first use). */
export async function handleDaemonSocket(daemon: Daemon, req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname === "/hub/health") return json(daemon.health());
  if (req.method === "POST" && url.pathname === "/hub/forget") return json((daemon.forget(str((await body(req)).project, "project")), { ok: true }));
  const root = req.headers.get(ROOT_HEADER);
  if (!root) throw new HttpError(400, `team: ${ROOT_HEADER} header missing (a session started before the hub upgrade? restart it)`);
  const project = await daemon.open(root, req.headers.get(CONFIG_HEADER) ?? join(root, CONFIG_FILE));
  return handleSocket(project.hub, req);
}

/** One project's agent API over the unix socket. */
export async function handleSocket(hub: Hub, req: Request): Promise<Response> {
  const url = new URL(req.url);
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method;
  const key = url.searchParams.get("key");

  if (method === "GET" && url.pathname === "/health") return json(hub.health());
  if (parts[0] === "sessions") {
    if (method === "POST" && parts[1] === "register") {
      const b = await body(req);
      return json(
        hub.register({
          sessionId: str(b.sessionId, "sessionId"),
          pid: Number(b.pid),
          role: str(b.role, "role"),
          preferredInstance: typeof b.preferredInstance === "number" ? b.preferredInstance : undefined,
          cwd: optStr(b.cwd),
          busySince: optStr(b.busySince),
        }),
      );
    }
    const sessionKey = parts[1] ?? "";
    if (method === "POST" && parts[2] === "ask") {
      const b = await body(req);
      const id = str(b.id, "id");
      if (parts.length === 3) return json(await hub.waitAsk(sessionKey, id, str(b.html, "html"), req.signal));
      if (parts.length === 4 && parts[3] === "settle") {
        if (typeof b.accepted !== "boolean") throw new HttpError(400, "team: accepted must be boolean");
        hub.settleAsk(sessionKey, id, b.accepted);
        return json({ ok: true });
      }
    }
    if (method === "POST" && parts[2] === "unregister") return json((hub.unregister(sessionKey), { ok: true }));
    if (method === "POST" && parts[2] === "state") {
      const b = await body(req);
      if (typeof b.busy === "boolean") hub.setBusy(sessionKey, b.busy);
      if ("model" in b || "effort" in b) hub.setSessionModel(sessionKey, optStr(b.model), optStr(b.effort));
      if ("problem" in b) hub.setProblem(sessionKey, sessionProblem(b.problem));
      return json({ ok: true });
    }
    if (method === "GET" && parts[2] === "poll") {
      const timeout = Number(url.searchParams.get("timeout") ?? 25_000);
      const seen = url.searchParams.get("model") ?? undefined;
      // The session's turn state at poll time (`turn=` = idle): heals a lost state post within one poll.
      const turn = url.searchParams.get("turn");
      if (turn !== null) hub.setBusy(sessionKey, turn !== "", turn ? Date.parse(turn) : undefined);
      return json(await hub.poll(sessionKey, Number.isFinite(timeout) ? timeout : 25_000, req.signal, seen, url.searchParams.get("hold") === "1"));
    }
    if (method === "POST" && parts[2] === "ack") return json((hub.ack(sessionKey, optStrings((await body(req)).ids, "ids") ?? []), { ok: true }));
  }
  if (method === "GET" && url.pathname === "/contract") return new Response(hub.contract(key ?? ""), { headers: { "content-type": "text/markdown" } });
  if (method === "GET" && url.pathname === "/who") return json(hub.who());
  if (method === "POST" && url.pathname === "/launch") {
    const b = await body(req);
    const plan = hub.launchPlan(str(b.role, "role"), { instance: optInstance(b.instance), fresh: b.fresh === true });
    if (!plan.resumed) plan.fork = await hub.seed(plan.role);
    return json(plan);
  }
  if (method === "GET" && url.pathname === "/roster") return json({ roster: hub.rosterView() });
  if (method === "POST" && url.pathname === "/roster/adopt") {
    const b = await body(req);
    return json({ entry: hub.adoptSession(str(b.role, "role"), str(b.sessionId, "sessionId")) });
  }
  if (method === "POST" && url.pathname === "/roster/forget") return json({ ok: hub.forgetSession(str((await body(req)).role, "role")) });
  if (method === "GET" && url.pathname === "/schedules") return json({ schedules: hub.schedules() });
  if (method === "POST" && parts[0] === "schedules" && parts[1] && parts[2] === "run") return json({ run: await hub.runSchedule(parts[1]) });
  if (method === "POST" && url.pathname === "/policy/check") {
    const b = await body(req);
    return json(hub.checkPolicy({ key: optStr(b.key), command: str(b.command, "command"), sub: b.sub === true }));
  }
  if (method === "GET" && url.pathname === "/queue") return json(await hub.queue(key ?? ""));
  if (method === "GET" && url.pathname === "/env") return json({ environments: hub.envList(key ?? undefined) });
  if (method === "POST" && url.pathname === "/env/action") {
    const b = await body(req);
    return json(await hub.envAction(optStr(b.key), envRequest(b), envWait(b.wait)));
  }
  if (method === "GET" && url.pathname === "/env/logs") return json(hub.envLogs(str(url.searchParams.get("copy"), "copy"), envLogsQuery(url.searchParams)));
  if (parts[0] === "cards") {
    if (method === "POST" && parts[1]) {
      const b = await body(req);
      const card = await cardOp(hub, parts[1], b, hub.actorOf(optStr(b.key)));
      return json({ card, next: hub.nextOf(card) });
    }
    if (method === "GET" && parts[1]) return json({ card: await hub.getCard(parts[1]) });
    if (method === "GET") {
      const q = url.searchParams;
      return json(
        await hub.listCards({
          status: q.get("status") ?? undefined,
          prefix: q.get("prefix") ?? undefined,
          assignee: q.get("assignee") ?? undefined,
          limit: q.has("limit") ? Number(q.get("limit")) : undefined,
        }),
      );
    }
  }
  if (method === "POST" && url.pathname === "/send") {
    const b = await body(req);
    return json(hub.send(hub.actorOf(optStr(b.key)), { to: [str(b.to, "to")], verb: optStr(b.verb), text: typeof b.text === "string" ? b.text : "", card: optStr(b.card) }));
  }
  if (method === "GET" && parts[0] === "roles" && parts[2] === "contract") {
    return new Response(hub.contractFor(parts[1] ?? "", Number(url.searchParams.get("instance") ?? 1)), { headers: { "content-type": "text/markdown" } });
  }
  throw new HttpError(404, "team: not found");
}

const SSE_PING_MS = 20_000;

/** Server-sent "change" events whenever something the board shows changes (any project); the page re-reads its queries. */
function changeStream(source: { onChange(fn: () => void): () => void }, signal: AbortSignal): Response {
  const encoder = new TextEncoder();
  let counter = 0;
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      send("retry: 2000\n\nevent: change\ndata: 0\n\n");
      const unsubscribe = source.onChange(() => send(`event: change\ndata: ${++counter}\n\n`));
      const ping = setInterval(() => {
        try {
          send(": ping\n\n");
        } catch {
          cleanup();
        }
      }, SSE_PING_MS);
      cleanup = () => {
        unsubscribe();
        clearInterval(ping);
      };
      signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" } });
}

const loopback = (host: string | null) => host !== null && /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);

/**
 * The owner's board over loopback TCP: machine routes (health, projects, live feed, usage), `/api/p/<project>/…` for a
 * project's API; `page` answers the GETs outside /api (the client app).
 */
export async function handleBoardRequest(daemon: Daemon, req: Request, page: (pathname: string) => Promise<Response>): Promise<Response> {
  if (!loopback(req.headers.get("host"))) throw new HttpError(403, "loopback only");
  const url = new URL(req.url);
  const method = req.method;
  if (method !== "GET") {
    const origin = req.headers.get("origin");
    if (!origin || !loopback(new URL(origin).host)) throw new HttpError(403, "cross-origin write refused");
  }
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== "api") {
    if (method === "GET") return page(url.pathname);
    throw new HttpError(404, "not found");
  }
  if (method === "GET" && parts.length === 2 && parts[1] === "health") return json(daemon.health());
  if (method === "GET" && parts.length === 2 && parts[1] === "projects") return json({ projects: daemon.list() });
  if (method === "GET" && parts.length === 2 && parts[1] === "events") return changeStream(daemon, req.signal);
  if (method === "GET" && parts.length === 2 && parts[1] === "usage") return json(await daemon.usage.get(url.searchParams.get("refresh") === "1"));
  if (parts[1] === "p" && parts[2]) {
    const project = daemon.get(parts[2]);
    if (!project) throw new HttpError(404, `team: unknown project ${parts[2]}`);
    return handleProjectApi(project.hub, req, url, parts.slice(3));
  }
  throw new HttpError(404, "not found");
}

/** One project's board API; `parts` is the path after `/api/p/<project>/`. */
async function handleProjectApi(hub: Hub, req: Request, url: URL, parts: string[]): Promise<Response> {
  const method = req.method;
  if (method === "GET" && parts[0] === "board") return json(await hub.board());
  if (method === "GET" && parts.length === 1 && parts[0] === "sources") {
    const origin = req.headers.get("origin");
    const site = req.headers.get("sec-fetch-site");
    if ((origin && origin !== url.origin) || (site && site !== "same-origin" && site !== "none")) throw new HttpError(403, "Same origin only");
    return json(await sources(hub.root, url.searchParams));
  }
  if (method === "POST" && parts.length === 3 && parts[0] === "asks" && parts[2] === "answer") {
    return json(await hub.answerAsk(parts[1], await body(req)));
  }
  if (method === "GET" && parts[0] === "chat") {
    const q = url.searchParams;
    return json(await hub.chat.page({ limit: optNumber(q.get("limit")) ?? 40, before: optNumber(q.get("before")), since: optNumber(q.get("since")) }));
  }
  if (method === "GET" && parts[0] === "activity") return json({ items: hub.activity(Number(url.searchParams.get("limit") ?? 200)) });
  if (method === "GET" && parts[0] === "cards" && parts[1] && parts[2] === "history") {
    hub.requireConfig();
    return json({ events: hub.events.history(parts[1]) });
  }
  if (method === "GET" && parts[0] === "prompts") return json({ prompts: hub.prompts() });
  if (method === "GET" && parts[0] === "model-roles") return json({ roles: await hub.modelRoles(url.searchParams.get("refresh") === "1") });
  if (method === "POST" && parts[0] === "roles" && parts[1] && parts[2] === "model") {
    const b = await body(req);
    const field = (v: unknown) => {
      if (v === null || v === undefined || v === "") return null;
      if (typeof v !== "string") throw new HttpError(400, "team: model and effort are strings or null");
      return v;
    };
    return json({ role: parts[1], ...hub.setRoleModel(parts[1], field(b.model), field(b.effort)) });
  }
  if (method === "POST" && parts[0] === "prompts" && parts[1] === "save") {
    const b = await body(req);
    const expect = b.expectMtime;
    if (expect !== null && typeof expect !== "number") throw new HttpError(400, "team: expectMtime must be a number or null");
    return json({ prompt: hub.savePrompt(str(b.path, "path"), typeof b.text === "string" ? b.text : "", expect) });
  }
  if (method === "GET" && parts[0] === "reports" && parts[1] && parts[2] === "file") return hub.reportFile(parts[1], str(url.searchParams.get("path"), "path"));
  if (method === "GET" && parts[0] === "reports" && parts[1] && !parts[2]) return json(hub.reportContent(parts[1]));
  if (method === "POST" && parts[0] === "reports" && parts[1] && parts[2] === "delete") {
    hub.deleteReportRun(parts[1], str((await body(req)).uuid, "uuid"));
    return json({ ok: true });
  }
  if (method === "POST" && parts[0] === "sessions" && parts[1] === "start") {
    const b = await body(req);
    return json(await hub.startSession(str(b.role, "role"), { instance: optInstance(b.instance), fresh: b.fresh === true }));
  }
  if (method === "POST" && parts[0] === "sessions" && parts[1] === "start-all") return json(await hub.startAll());
  if (method === "POST" && parts[0] === "sessions" && parts[1] === "stop-all") return json(hub.stopAll());
  if (method === "POST" && parts[0] === "sessions" && parts[1] === "pause-all") return json(hub.pauseAll());
  if (method === "POST" && parts[0] === "sessions" && parts[1] === "play-all") return json(await hub.playAll());
  if (method === "POST" && parts[0] === "sessions" && (parts[1] === "pause" || parts[1] === "play")) {
    const b = await body(req);
    const role = str(b.role, "role");
    const instance = optInstance(b.instance) ?? 1;
    return json(parts[1] === "play" ? await hub.play(role, instance) : hub.pause(role, instance));
  }
  if (method === "POST" && parts[0] === "sessions" && (parts[1] === "stop" || parts[1] === "interrupt" || parts[1] === "restart")) {
    const b = await body(req);
    const role = str(b.role, "role");
    const instance = optInstance(b.instance) ?? 1;
    return json(parts[1] === "restart" ? await hub.restartSession(role, instance) : hub.controlSession(role, instance, parts[1]));
  }
  if (method === "POST" && parts[0] === "env" && parts[1] === "action") {
    const b = await body(req);
    return json(await hub.envAction(undefined, envRequest(b), envWait(b.wait)));
  }
  if (method === "GET" && parts[0] === "env" && parts[1] === "logs") {
    return json(hub.envLogs(str(url.searchParams.get("copy"), "copy"), envLogsQuery(url.searchParams)));
  }
  if (method === "POST" && parts[0] === "schedules" && parts[1] && parts[2] === "run") return json({ run: await hub.runSchedule(parts[1]) });
  if (method === "GET" && parts[0] === "contract" && parts[1]) {
    return new Response(hub.contractFor(parts[1], Number(url.searchParams.get("instance") ?? 1)), { headers: { "content-type": "text/markdown; charset=utf-8" } });
  }
  if (method === "POST" && parts[0] === "cards" && parts[1] && !parts[2]) {
    const card = await cardOp(hub, parts[1], await body(req), OWNER_ACTOR);
    return json({ card, next: hub.nextOf(card) });
  }
  if (method === "POST" && parts[0] === "send") {
    const b = await body(req);
    return json(hub.send(OWNER_ACTOR, { to: optStrings(b.to, "to") ?? [], text: str(b.text, "text"), card: optStr(b.card) }));
  }
  throw new HttpError(404, "not found");
}

/** Wraps a handler: known errors → `{ error }` with their status; anything else → 500 and a log line. */
export function guarded(handler: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    try {
      return await handler(req);
    } catch (error) {
      const http = toHttpError(error);
      if (http) return json({ error: http.message }, http.status);
      console.error(new Date().toISOString(), req.method, req.url, error);
      return json({ error: `team: hub error: ${(error as Error).message}` }, 500);
    }
  };
}
