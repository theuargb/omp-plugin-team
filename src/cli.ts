#!/usr/bin/env bun
// omp-team CLI: setup wizard, hub control, team status, contracts, health checks, role session launcher, board.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { constants } from "node:os";
import { createInterface, type Interface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { HubClient, HubError, isConnectionError } from "./client/hub-client.ts";
import { ConfigError, loadConfig } from "./config/load.ts";
import { renderContract } from "./contract/render.ts";
import { envCopies } from "./env/copies.ts";
import { envDetail, envLine } from "./env/format.ts";
import { ENV_ACTIONS, type EnvAction, type EnvActionResponse, type EnvView } from "./env/types.ts";
import { acquire, type LockSpec, LockTimeoutError, lockDirs, readLocks, specsFor } from "./locks/locks.ts";
import { configPath, findTeamRoot, SERVICE_NAME, serviceFile, stateDir } from "./shared/paths.ts";
import { type DaemonHealth, type Health, type LaunchPlan, launchModelArgs, launchSessionArgs, type RosterView, type WhoResponse } from "./shared/protocol.ts";
import { countCards, formatReport, PLUGIN_DIR, PRESETS, type Preset, renderConfig, runInit } from "./setup/init.ts";
import { installService, lingerOff, serviceState, serviceVerb, stopHub, uninstallService, waitHealthy } from "./setup/service.ts";
import { listWorktrees, prepareWorktree, removeWorktree, slotOf, worktreeSlot } from "./worktree/worktree.ts";

const HUB_MAIN = fileURLToPath(new URL("./hub/main.ts", import.meta.url));

const USAGE = `omp-team — a team of role agents for oh-my-pi

  omp-team init [--preset small|solo] [--tracker-dir DIR] [--implementers N] [--yes] [--force] [--cwd DIR]
                                 set a project up (interactive unless --yes)
  omp-team start <role> [--instance N] [--new] [omp args…]
                                 open <role>'s omp session (resumes its last one; --new starts fresh)
  omp-team sessions                   the omp session each role instance resumes
  omp-team sessions adopt <role>[#N] <session-id> | forget <role>[#N]
  omp-team board [--open]             print (or open) the owner's board URL (this project's, or every project's outside one)
  omp-team projects                   projects the hub serves: live sessions, root, problems
  omp-team projects forget [<id|root>]   stop serving a project (default: this one)
  omp-team who                        live role sessions and inbox counts
  omp-team contract <role> [--instance N]  print what a role's session is told
  omp-team doctor                     check bun, config, cards, prompts, git-ignore, locks, hub, plugin
  omp-team hub run|start|stop|restart|status   the machine-wide hub (one per user, serves every project)
  omp-team service install|uninstall|status   run the machine-wide hub as a systemd user service (schedules fire and start role sessions without you)
  omp-team schedules                  scheduled role runs: next fire, last outcome
  omp-team schedule run <id>          fire a schedule now
  omp-team lock <res>[,<res>…] [--label L] [--wait SECONDS] -- <cmd…>
                                 run <cmd> holding the named resource locks (exit 75: gave up waiting)
  omp-team locks                      resource locks: holders and waiters
  omp-team env [list] | show <copy>   team environments: services, url, served checkout, hold, queue
  omp-team env logs <copy> [--service S | --task T] [--lines N]
  omp-team env start|stop|restart <copy> [--service S] [--from SLOT]
  omp-team env run <copy> <task> [--from SLOT]
  omp-team env hold <copy> --reason R | release <copy>
  omp-team worktree [list]            per-role worktrees: path, branch, prepared, head
  omp-team worktree prepare <role>[#N]   create the worktree and run its setup when its inputs changed
  omp-team worktree remove <role>[#N] [--force]
`;

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const SESSION_FLAGS: Record<string, true> = { "--session-id": true, "--resume": true, "-r": true, "--continue": true, "-c": true, "--restore": true };

async function startCommand(args: string[]): Promise<void> {
  const role = args[0];
  if (!role || role.startsWith("-")) throw new Error("usage: omp-team start <role> [--instance N] [--new] [omp args…]");
  const rest: string[] = [];
  let instance: number | undefined;
  let fresh = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--new") fresh = true;
    else if (a === "--instance") instance = Number(args[++i]);
    else rest.push(a);
  }
  if (rest.some((a) => SESSION_FLAGS[a.split("=")[0]!])) {
    console.error("omp-team start picks the session itself; use --new for a fresh one");
    process.exit(2);
  }
  const root = requireRoot();
  const client = new HubClient(root);
  await client.ensureHub();
  let plan = await client.post<LaunchPlan>("/launch", { role, instance, fresh });
  const config = loadConfig(root);
  const slot = worktreeSlot(config, root, role, plan.instance);
  if (slot) {
    await prepareVerbose(config, root, slot);
    // The setup may have taken minutes: refuse when the slot was started elsewhere meanwhile.
    plan = await client.post<LaunchPlan>("/launch", { role, instance: plan.instance, fresh });
  }
  console.error(`omp-team: ${plan.label} ${plan.resumed ? "resumes" : "starts new"} session ${plan.sessionId}${plan.cwd === root ? "" : ` in ${plan.cwd}`}`);
  const own = rest.some((a) => a === "--model" || a.startsWith("--model="));
  const model = own ? [] : launchModelArgs(config.roles.get(role)?.model ?? null);
  const child = Bun.spawn(["omp", ...launchSessionArgs(plan), ...model, ...rest], {
    cwd: plan.cwd,
    stdio: ["inherit", "inherit", "inherit"],
    env: { ...process.env, OMP_TEAM_ROLE: role, OMP_TEAM_INSTANCE: String(plan.instance) },
  });
  process.exit(await child.exited);
}

/** Prepares a worktree with its setup output on stderr, announced only when the setup runs. */
async function prepareVerbose(config: ReturnType<typeof loadConfig>, root: string, slot: ReturnType<typeof slotOf>): Promise<void> {
  let announced = false;
  await prepareWorktree(config, root, slot, {
    onOutput: (text) => {
      if (!announced) console.error(`omp-team: preparing worktree ${slot.name} (${slot.path})`);
      announced = true;
      process.stderr.write(text);
    },
  });
}

async function worktreeCommand(args: string[]): Promise<void> {
  const root = requireRoot();
  const config = loadConfig(root);
  const sub = args[0] ?? "list";
  if (sub === "list") {
    const all = listWorktrees(config, root);
    if (!all.length) return void console.log("no role has a worktree (roles.<role>.worktree)");
    for (const w of all) {
      const state = !w.exists ? "not created" : w.prepared ? "prepared" : "needs setup";
      console.log(`${w.label.padEnd(16)} ${w.path}  ${w.branch}  ${state}${w.head ? `  ${w.head}${w.dirty ? "+dirty" : ""}` : ""}`);
    }
    return;
  }
  const target = args[1];
  if (!target || (sub !== "prepare" && sub !== "remove")) throw new Error("usage: omp-team worktree [list] | prepare <role>[#N] | remove <role>[#N] [--force]");
  const slot = slotOf(config, root, target);
  if (sub === "prepare") {
    await prepareVerbose(config, root, slot);
    return void console.log(slot.path);
  }
  const client = new HubClient(root);
  await client.ensureHub();
  const who = await client.get<WhoResponse>("/who");
  if (who.sessions.some((s) => s.role === slot.role && s.instance === slot.instance)) throw new Error(`team: ${slot.label} is running; stop it first`);
  removeWorktree(config, root, slot, args.includes("--force"));
  console.log(`removed ${slot.path} (branch ${slot.branch} kept)`);
}

async function envCommand(args: string[]): Promise<void> {
  const client = new HubClient(requireRoot());
  await client.ensureHub();
  const sub = args[0] ?? "list";
  if (sub === "list" || sub === "show") {
    const { environments } = await client.get<{ environments: EnvView[] }>("/env");
    if (!environments.length) return void console.log("no environments configured");
    if (sub === "list") return void console.log(environments.map(envLine).join("\n"));
    const view = environments.find((v) => v.copy === args[1]) ?? environments.find((v) => v.env === args[1]);
    if (!view) throw new Error(`team: no environment copy ${args[1] ?? ""} (copies: ${environments.map((v) => v.copy).join(", ")})`);
    return void console.log(envDetail(view));
  }
  if (sub === "logs") {
    const copy = args[1];
    if (!copy) throw new Error("usage: omp-team env logs <copy> [--service S | --task T] [--lines N]");
    const q = new URLSearchParams({ copy, lines: flag(args, "--lines") ?? "200" });
    for (const name of ["service", "task"]) {
      const value = flag(args, `--${name}`);
      if (value) q.set(name, value);
    }
    const r = await client.get<{ file: string; text: string }>(`/env/logs?${q}`);
    console.error(r.file);
    return void process.stdout.write(r.text.endsWith("\n") || !r.text ? r.text : `${r.text}\n`);
  }
  if (!ENV_ACTIONS.includes(sub as EnvAction)) throw new Error(`unknown env command ${sub}\n${USAGE}`);
  const copy = args[1];
  if (!copy || copy.startsWith("-")) throw new Error(`usage: omp-team env ${sub} <copy>${sub === "run" ? " <task>" : ""}`);
  const task = sub === "run" ? args[2] : undefined;
  if (sub === "run" && (!task || task.startsWith("-"))) throw new Error("usage: omp-team env run <copy> <task>");
  const r = await client.post<EnvActionResponse>("/env/action", {
    env: copy,
    action: sub,
    task,
    service: flag(args, "--service"),
    from: flag(args, "--from"),
    reason: flag(args, "--reason"),
    wait: 600,
  });
  console.log(r.text);
  if (/FAILED/.test(r.text)) process.exit(1);
}

async function sessionsCommand(args: string[]): Promise<void> {
  const client = new HubClient(requireRoot());
  await client.ensureHub();
  const [sub, slot, id] = args;
  if (sub === "adopt") {
    if (!slot || !id) throw new Error("usage: omp-team sessions adopt <role>[#N] <session-id>");
    const { entry } = await client.post<{ entry: RosterView }>("/roster/adopt", { role: slot, sessionId: id });
    return console.log(`adopted ${entry.sessionId} as ${entry.label}`);
  }
  if (sub === "forget") {
    if (!slot) throw new Error("usage: omp-team sessions forget <role>[#N]");
    const { ok } = await client.post<{ ok: boolean }>("/roster/forget", { role: slot });
    return console.log(ok ? `forgot ${slot}'s session` : `${slot} has no session on record`);
  }
  if (sub) throw new Error(`unknown sessions command ${sub}\n${USAGE}`);
  const { roster } = await client.get<{ roster: RosterView[] }>("/roster");
  if (!roster.length) return console.log("no role sessions on record yet (they are recorded when a role session binds)");
  for (const e of roster) console.log(`${e.label.padEnd(16)} ${e.sessionId} ${e.at} ${e.live ? `live pid ${e.live}` : "not running"}`);
}

interface ScheduleLine {
  id: string;
  role: string;
  cron: string;
  next: string | null;
  current?: { at: string; outcome: string; detail: string };
  last?: { at: string; outcome: string; detail: string };
}

const localTime = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "short", timeStyle: "short" });

async function schedulesCommand(): Promise<void> {
  const client = new HubClient(requireRoot());
  await client.ensureHub();
  const { schedules } = await client.get<{ schedules: ScheduleLine[] }>("/schedules");
  if (!schedules.length) return console.log("no schedules (team.jsonc: schedules)");
  for (const s of schedules) {
    const last = s.last ? `last ${s.last.outcome} ${localTime(s.last.at)} ${s.last.detail}` : "never ran";
    console.log(`${s.id.padEnd(14)} ${s.role.padEnd(12)} ${s.cron.padEnd(14)} next ${s.next ? localTime(s.next) : "off"}  ${last}`);
    if (s.current) console.log(`  now ${s.current.outcome} since ${localTime(s.current.at)}: ${s.current.detail}`);
  }
}

async function scheduleCommand(args: string[]): Promise<void> {
  if (args[0] !== "run" || !args[1]) throw new Error("usage: omp-team schedule run <id>");
  const client = new HubClient(requireRoot());
  await client.ensureHub();
  const { run } = await client.post<{ run: { outcome: string; detail: string } }>(`/schedules/${encodeURIComponent(args[1])}/run`, {});
  console.log(`${run.outcome}: ${run.detail}`);
}

async function lockCommand(args: string[]): Promise<void> {
  const sep = args.indexOf("--");
  const cmd = sep >= 0 ? args.slice(sep + 1) : [];
  const opts = sep >= 0 ? args.slice(0, sep) : args;
  if (!cmd.length) {
    console.error("usage: omp-team lock <res>[,<res>…] [--label L] [--wait SECONDS] -- <cmd…>");
    process.exit(2);
  }
  const specsJson = flag(opts, "--specs");
  let specs: LockSpec[];
  let root = resolve(flag(opts, "--root") ?? process.cwd());
  if (specsJson) specs = JSON.parse(specsJson) as LockSpec[];
  else {
    const names = opts[0] && !opts[0].startsWith("--") ? opts[0].split(",").filter(Boolean) : [];
    if (!names.length) {
      console.error("usage: omp-team lock <res>[,<res>…] [--label L] [--wait SECONDS] -- <cmd…>");
      process.exit(2);
    }
    root = requireRoot();
    specs = specsFor(loadConfig(root), root, names);
  }
  const wait = Number(flag(opts, "--wait") ?? process.env.OMP_TEAM_LOCK_WAIT ?? 1800);
  const held = new Set((process.env.OMP_TEAM_LOCKS ?? "").split(",").filter(Boolean));
  let release: () => void;
  try {
    release = await acquire(specs, { label: flag(opts, "--label") ?? "human", command: cmd.join(" "), root }, {
      waitMs: wait * 1000,
      onWait: (text) => console.error(text),
      held,
    });
  } catch (error) {
    if (!(error instanceof LockTimeoutError)) throw error;
    console.error(error.message);
    process.exit(75);
  }
  const env = { ...process.env, OMP_TEAM_LOCKS: [...new Set([...held, ...specs.map((s) => s.resource)])].join(",") };
  const child = Bun.spawn(cmd, { stdio: ["inherit", "inherit", "inherit"], env });
  for (const signal of SIGNALS) process.on(signal, () => child.kill(signal));
  const code = await child.exited;
  release();
  process.exit(child.signalCode ? 128 + (constants.signals[child.signalCode as keyof typeof constants.signals] ?? 0) : code);
}

function locksCommand(): void {
  const root = requireRoot();
  const states = readLocks(loadConfig(root), root);
  if (!states.length) return console.log("no resources configured (team.jsonc: resources)");
  for (const s of states) {
    console.log(`${s.resource} (${s.scope}, ${s.holders.length}/${s.capacity})${s.description ? ` — ${s.description}` : ""}`);
    for (const h of s.holders) console.log(`  slot ${h.slot}: ${h.label} pid ${h.pid} since ${h.since}: ${h.command}`);
    for (const w of s.waiting) console.log(`  waiting: ${w.label} pid ${w.pid} since ${w.since}: ${w.command}`);
  }
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function requireRoot(cwd = process.cwd()): string {
  const root = findTeamRoot(cwd);
  if (!root) {
    console.error("omp-team: no .agents/team.jsonc here or above. Run: omp-team init");
    process.exit(1);
  }
  return root;
}

async function serviceCommand(sub: string | undefined): Promise<void> {
  switch (sub) {
    case "install": {
      const h = await installService();
      console.log(`hub service ${SERVICE_NAME} enabled · board ${h.board ?? "–"} · ${h.projects.length} projects`);
      if (lingerOff()) console.log(`note: schedules fire only while you are logged in (for runs while logged out: loginctl enable-linger ${process.env.USER ?? "$USER"})`);
      return;
    }
    case "uninstall":
      return console.log(uninstallService() ? "hub service removed" : "no hub service installed");
    case "status":
    case undefined: {
      const s = serviceState();
      return console.log(s.installed ? `${SERVICE_NAME}: enabled ${s.enabled}, active ${s.active}` : "no hub service installed");
    }
    default:
      throw new Error(`unknown service command ${sub}\n${USAGE}`);
  }
}

async function health<T extends Health | DaemonHealth>(client: HubClient, path: "/health" | "/hub/health"): Promise<T | undefined> {
  try {
    return await client.get<T>(path);
  } catch (error) {
    if (isConnectionError(error)) return undefined;
    throw error;
  }
}

function whoTable(who: WhoResponse): string {
  const rows = [
    ...who.sessions.map((s) => `${s.label.padEnd(16)} ${s.busy ? "working" : "idle   "}  pid ${String(s.pid).padEnd(8)} ${s.pending} pending`),
    ...who.idleRoles.map((r) => `${r.role.padEnd(16)} not running${r.pending ? `  ${r.pending} waiting in inbox` : ""}`),
  ];
  return rows.join("\n") || "no roles";
}

async function ask(rl: Interface, question: string, fallback: string): Promise<string> {
  const answer = (await rl.question(`${question} [${fallback}] `)).trim();
  return answer || fallback;
}

async function init(args: string[]): Promise<void> {
  let root = resolve(flag(args, "--cwd") ?? process.cwd());
  let preset = (flag(args, "--preset") ?? "small") as Preset;
  let trackerDir = flag(args, "--tracker-dir");
  let implementers = flag(args, "--implementers") ? Number(flag(args, "--implementers")) : undefined;
  let force = args.includes("--force");

  if (!args.includes("--yes")) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log("omp-team setup — answers in [brackets] are the defaults.\n");
      const git = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: root, encoding: "utf8" });
      root = resolve(await ask(rl, "Project root", git.status === 0 ? git.stdout.trim() : root));
      if (existsSync(resolve(root, ".agents/team.jsonc"))) {
        force = /^y/i.test(await ask(rl, ".agents/team.jsonc exists. Overwrite?", "no"));
        if (!force) return console.log("Nothing changed.");
      }
      console.log("\nPresets:");
      for (const [name, text] of Object.entries(PRESETS)) console.log(`  ${name.padEnd(8)} ${text}`);
      preset = (await ask(rl, "Preset", preset)) as Preset;
      if (!(preset in PRESETS)) throw new Error(`unknown preset ${preset}`);
      const existing = ["reports/cards", ".agents/cards", "cards"].find((d) => existsSync(resolve(root, d)));
      trackerDir = await ask(rl, "Card folder (one JSON file per card, the folder is the status)", trackerDir ?? existing ?? "reports/cards");
      if (/"implementer"\s*:/.test(renderConfig({ root, preset }))) {
        implementers = Number(await ask(rl, "Implementer sessions that may run at once (1–9)", String(implementers ?? (preset === "small" ? 2 : 1))));
      }
    } finally {
      rl.close();
    }
  }
  if (!(preset in PRESETS)) throw new Error(`unknown preset ${preset} (${Object.keys(PRESETS).join(", ")})`);
  if (implementers !== undefined && !(implementers >= 1 && implementers <= 9)) throw new Error("--implementers must be 1–9");
  const report = await runInit({ root, preset, trackerDir, implementers, force });
  console.log(formatReport(report, preset));
}

async function doctor(): Promise<void> {
  const root = requireRoot();
  let failed = false;
  const line = (ok: boolean, text: string) => {
    if (!ok) failed = true;
    console.log(`${ok ? "✓" : "✗"} ${text}`);
  };
  line(!!Bun.which("bun"), `bun ${Bun.version} in PATH (runs the hub)`);
  let config;
  try {
    config = loadConfig(root);
    line(true, `config ${configPath(root)}: ${config.roles.size} roles, ${config.statuses.length} statuses`);
  } catch (error) {
    line(false, error instanceof ConfigError ? error.message : String(error));
  }
  if (config) {
    const cards = await countCards(root, config);
    if ("error" in cards) line(false, `tracker ${config.trackerDir}: ${cards.error}`);
    else line(true, `tracker ${config.trackerDir}: ${cards.total} cards${cards.total ? ` (${Object.entries(cards.byStatus).map(([s, n]) => `${s} ${n}`).join(", ")})` : ""}`);
    for (const def of config.roles.values()) {
      if (def.prompt) line(existsSync(resolve(root, def.prompt)), `prompt of ${def.name}: ${def.prompt}`);
    }
    if (config.handbook) line(existsSync(resolve(root, config.handbook)), `handbook: ${config.handbook}`);
    if (config.environments.size) {
      line(!!Bun.which("bash"), "bash for environment commands");
      for (const env of config.environments.values()) {
        const copies = envCopies(config).filter((c) => c.env === env).map((c) => c.name);
        console.log(`· environment ${env.id}: ${copies.join(", ")}; services ${env.serviceOrder.join(", ")}${env.tasks.size ? `; tasks ${[...env.tasks.keys()].join(", ")}` : ""}`);
      }
    }
    if ([...config.roles.values()].some((r) => r.worktree)) {
      const git = spawnSync("git", ["-C", root, "worktree", "list"], { encoding: "utf8" });
      line(git.status === 0, git.status === 0 ? "git worktrees available" : "worktrees need git");
      if (git.status === 0) {
        for (const w of listWorktrees(config, root)) {
          const state = !w.exists ? "not created (created on first start)" : w.prepared ? "prepared" : "setup pending (runs on next start)";
          console.log(`· worktree ${w.label}: ${w.path} ${state}`);
        }
      }
    }
    const state = stateDir(root, config.stateDir);
    const ignored = spawnSync("git", ["check-ignore", "-q", resolve(state, "hub.pid")], { cwd: root }).status === 0;
    const inGit = spawnSync("git", ["rev-parse", "--git-dir"], { cwd: root }).status === 0;
    if (inGit) line(ignored, `state dir ${config.stateDir ?? ".team"}/ is git-ignored`);
    for (const dir of lockDirs(config, root)) {
      try {
        mkdirSync(dir, { recursive: true });
        const probe = join(dir, `.probe.${process.pid}`);
        writeFileSync(probe, "");
        rmSync(probe);
        line(true, `locks: ${dir} writable`);
      } catch (error) {
        line(false, `locks: ${dir} not writable: ${(error as Error).message}`);
      }
    }
  }
  const service = serviceState();
  if (service.installed) line(service.active === "active", `hub service ${SERVICE_NAME}: ${service.enabled}, ${service.active}`);
  else if (config?.schedules.size) console.log("· no hub service: schedules fire only while a hub runs (omp-team service install)");
  if (Bun.which("omp-team")) line(true, "omp-team on PATH");
  else console.log(`· omp-team not on PATH (scripts call it): ln -s ${PLUGIN_DIR}/src/cli.ts ~/.local/bin/omp-team`);
  const client = new HubClient(root);
  const h = (await health<DaemonHealth>(client, "/hub/health")) && (await health<Health>(client, "/health"));
  if (h) {
    line(!h.configError && !h.trackerError, `hub v${h.version} running · board ${h.board ?? "–"}${h.configError ? ` · config: ${h.configError}` : ""}${h.trackerError ? ` · tracker: ${h.trackerError}` : ""}`);
  } else console.log("· hub not running (starts with the first role session, or: omp-team hub start)");
  const plugins = spawnSync("omp", ["plugin", "list"], { encoding: "utf8", timeout: 20_000 });
  if (plugins.status === 0) line(/omp-team/.test(plugins.stdout), `omp plugin omp-team installed${/omp-team/.test(plugins.stdout) ? "" : ` (run: omp plugin link ${PLUGIN_DIR})`}`);
  else console.log("· omp not found in PATH (cannot check the plugin)");
  if (failed) process.exit(1);
}

/** Starts the hub when needed; inside a project also opens it there and answers with its project-scoped board URL. */
async function ensure(): Promise<{ version: string; socket: string; board?: string }> {
  const root = findTeamRoot(process.cwd());
  return root ? new HubClient(root).ensureHub() : new HubClient().ensureDaemon();
}

async function hubCommand(sub: string | undefined): Promise<void> {
  const unit = existsSync(serviceFile());
  switch (sub) {
    case "run": {
      const out = spawnSync("bun", [HUB_MAIN], { stdio: "inherit" });
      process.exit(out.status ?? 1);
      break;
    }
    case "start": {
      const h = await ensure();
      console.log(`hub v${h.version} · socket ${h.socket} · board ${h.board ?? "–"}`);
      break;
    }
    case "stop":
      if (unit) {
        try {
          serviceVerb("stop");
          console.log(`hub stopped (${SERVICE_NAME})`);
        } catch (error) {
          // A live role session saw the hub go and started the unit again, which cancels the stop job.
          if (!/canceled/.test((error as Error).message)) throw error;
          console.log(`hub stopped; live role sessions started it again (${SERVICE_NAME})`);
        }
      } else console.log((await stopHub()) ? "hub stopped" : "hub not running");
      break;
    case "restart": {
      if (unit) serviceVerb("restart");
      else await stopHub();
      if (unit) await waitHealthy();
      const h = await ensure();
      console.log(`hub v${h.version} restarted · board ${h.board ?? "–"} (sessions re-register on their own)`);
      break;
    }
    case "status":
    case undefined: {
      const h = await health<DaemonHealth>(new HubClient(), "/hub/health");
      if (!h) return console.log("hub not running");
      console.log(JSON.stringify(h, null, 2));
      break;
    }
    default:
      throw new Error(`unknown hub command ${sub}\n${USAGE}`);
  }
}

async function projectsCommand(args: string[]): Promise<void> {
  const client = new HubClient();
  if (args[0] === "forget") {
    const project = args[1] ?? requireRoot();
    await client.ensureDaemon();
    await client.post("/hub/forget", { project });
    return console.log(`forgot ${project}`);
  }
  if (args[0]) throw new Error(`unknown projects command ${args[0]}\n${USAGE}`);
  const { projects } = await client.ensureDaemon();
  if (!projects.length) return console.log("no projects yet (a project registers when a role session or omp-team command runs in it)");
  for (const p of projects) {
    console.log(`${p.id.padEnd(20)} ${p.sessions} live ${p.busy} busy  ${p.root}`);
    const problem = p.configError ?? p.trackerError;
    if (problem) console.log(`  ✗ ${problem}`);
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "init":
      return init(args);
    case "start":
      return startCommand(args);
    case "sessions":
      return sessionsCommand(args);
    case "board": {
      const h = await ensure();
      console.log(h.board ?? "board not served");
      if (args.includes("--open") && h.board) spawnSync("xdg-open", [h.board], { stdio: "ignore" });
      return;
    }
    case "who": {
      const client = new HubClient(requireRoot());
      await client.ensureHub();
      return console.log(whoTable(await client.get<WhoResponse>("/who")));
    }
    case "contract": {
      const role = args[0];
      if (!role) throw new Error("usage: omp-team contract <role> [--instance N]");
      const root = requireRoot();
      const config = loadConfig(root);
      if (!config.roles.has(role)) throw new Error(`unknown role ${role} (roles: ${[...config.roles.keys()].join(", ")})`);
      return void process.stdout.write(renderContract(config, root, { role, instance: Number(flag(args, "--instance") ?? 1) }));
    }
    case "doctor":
      return doctor();
    case "hub":
      return hubCommand(args[0]);
    case "projects":
      return projectsCommand(args);
    case "service":
      return serviceCommand(args[0]);
    case "schedules":
      return schedulesCommand();
    case "schedule":
      return scheduleCommand(args);
    case "lock":
      return lockCommand(args);
    case "locks":
      return locksCommand();
    case "env":
      return envCommand(args);
    case "worktree":
      return worktreeCommand(args);
    case undefined:
    case "help":
    case "--help":
    case "-h":
      return void console.log(USAGE);
    default:
      throw new Error(`unknown command ${command}\n${USAGE}`);
  }
}

main().catch((error: unknown) => {
  // Hub errors already read "team: …".
  console.error(error instanceof HubError ? error.message : `omp-team: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
