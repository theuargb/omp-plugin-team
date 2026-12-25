#!/usr/bin/env bun
// The machine hub: `bun src/hub/main.ts`. One per user (pid file lock in the team home); serves every project on one
// unix socket and one board port. The omp extension and the CLI start it on demand.
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { CONFIG_FILE, homeFiles, socketPath, teamHome } from "../shared/paths.ts";
import { isoNow } from "../shared/time.ts";
import { type BoardBundle, buildBoard, bundleResponse, CLIENT_DIR } from "./board-bundle.ts";
import { Daemon } from "./daemon.ts";
import { retireLegacyUnits } from "./legacy.ts";
import { guarded, handleBoardRequest, handleDaemonSocket } from "./server.ts";

const TICK_MS = 2_000;
const DEFAULT_PORT = 7420;

if (process.argv.length > 2) {
  console.error("usage: bun src/hub/main.ts (no arguments; one hub serves every project)");
  process.exit(2);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Takes the pid file; false when another live hub holds it. */
function lock(pidFile: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(pidFile, "wx");
      writeFileSync(fd, `${process.pid}\n`);
      closeSync(fd);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      if (pid && alive(pid)) return false;
      unlinkSync(pidFile);
    }
  }
  return false;
}

/** `OMP_TEAM_BOARD_PORT` (0 = any free port), default 7420. */
function boardPort(): number {
  const raw = process.env.OMP_TEAM_BOARD_PORT;
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (Number.isInteger(port) && port >= 0 && port <= 65535) return port;
  console.error(`OMP_TEAM_BOARD_PORT=${raw} is not a port; using ${DEFAULT_PORT}`);
  return DEFAULT_PORT;
}

mkdirSync(teamHome(), { recursive: true });
const files = homeFiles();
if (!lock(files.pid)) process.exit(0);
const daemon = new Daemon({ version: pkg.version, registry: files.projects });

const sock = socketPath();
if (existsSync(sock)) unlinkSync(sock);
const handleSocketGuarded = guarded((req) => handleDaemonSocket(daemon, req));
// @ts-expect-error Bun's types leave out `idleTimeout` for unix sockets; the runtime honours it.
const socketServer: Bun.Server<undefined> = Bun.serve({
  unix: sock,
  // Polls, asks and env actions hold their request. Server-wide, because Bun before 1.4.4 ignores
  // `server.timeout(req)` on unix sockets (oven-sh/bun#43816), and a cut poll makes the session re-register.
  idleTimeout: 0,
  fetch: handleSocketGuarded,
});
chmodSync(sock, 0o600);

// The board app is built on the first page request and kept in memory (OMP_TEAM_BOARD_DEV=1: unminified, rebuilt on
// the next request after a client file changes; no HMR). It holds no data and goes through the board guards.
const dev = process.env.OMP_TEAM_BOARD_DEV === "1";
let bundle: Promise<BoardBundle> | undefined;
const page = async (path: string) => {
  bundle ??= buildBoard(dev);
  try {
    return bundleResponse(await bundle, path);
  } catch (error) {
    bundle = undefined;
    throw error;
  }
};
if (dev) watch(CLIENT_DIR, { recursive: true }, () => (bundle = undefined));
const handleBoardGuarded = guarded((req) => handleBoardRequest(daemon, req, page));
/** Requests that may stay open: the live feed, env actions, and session starts, restarts and schedule runs (a worktree setup may run). */
const UNTIMED = /^\/api\/(events|p\/[^/]+\/(sessions\/(start|start-all|restart|play|play-all)|schedules\/[^/]+\/run|env\/action))$/;
function serveBoard(port: number): Bun.Server<undefined> {
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 60,
    fetch(req, server) {
      if (UNTIMED.test(new URL(req.url).pathname)) server.timeout(req, 0);
      return handleBoardGuarded(req);
    },
  });
}
let boardServer: Bun.Server<undefined>;
try {
  boardServer = serveBoard(boardPort());
} catch {
  boardServer = serveBoard(0); // port taken: any free one; board.url says which
}
const board = `http://127.0.0.1:${boardServer.port}/`;
writeFileSync(files.board, `${board}\n`);
daemon.setEndpoints(sock, board);

// Projects served by per-project hub units before the machine hub, then the registry.
for (const root of retireLegacyUnits()) {
  const config = join(root, CONFIG_FILE);
  if (!existsSync(config)) {
    console.error(isoNow(), `legacy unit root ${root} has no ${CONFIG_FILE}; not serving it`);
    continue;
  }
  await daemon.open(root, config).catch((error: unknown) => console.error(isoNow(), `${root}: ${(error as Error).message}`));
}
await daemon.load();

console.log(`${isoNow()} omp-team hub ${pkg.version} socket=${sock} board=${board} projects=${daemon.list().length}`);

let stopping = false;
const tick = () => void daemon.tick().catch((error: unknown) => console.error(isoNow(), "tick failed:", error));
const timer = setInterval(tick, TICK_MS);
tick();

function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  socketServer.stop(true);
  boardServer.stop(true);
  for (const file of [sock, files.pid, files.board]) {
    try {
      unlinkSync(file);
    } catch {
      // already gone
    }
  }
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
