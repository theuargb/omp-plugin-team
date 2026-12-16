#!/usr/bin/env bun
// The hub process: `bun src/hub/main.ts --root <team root>`. One per root (pid file lock); the omp extension and the
// CLI start it on demand.
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, watch, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { hubFiles, socketPath, stateDir } from "../shared/paths.ts";
import { type BoardBundle, buildBoard, bundleResponse, CLIENT_DIR } from "./board-bundle.ts";
import { Hub } from "./hub.ts";
import { guarded, handleBoard, handleSocket } from "./server.ts";

const TICK_MS = 2_000;

function argRoot(): string {
  const i = process.argv.indexOf("--root");
  const root = i >= 0 ? process.argv[i + 1] : undefined;
  if (!root) {
    console.error("usage: bun src/hub/main.ts --root <team root>");
    process.exit(2);
  }
  return resolve(root);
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

const root = argRoot();
const hub = new Hub(root, { version: pkg.version });
const files = hubFiles(stateDir(root, hub.config?.stateDir));
mkdirSync(stateDir(root, hub.config?.stateDir), { recursive: true });
if (!lock(files.pid)) process.exit(0);

const sock = socketPath(root);
if (existsSync(sock)) unlinkSync(sock);
const handleSocketGuarded = guarded(hub, handleSocket);
const socketServer = Bun.serve({
  unix: sock,
  fetch(req, server) {
    // Long polls hold a request for up to 60 s; the default idle timeout is 10 s. Env actions wait up to 600 s.
    const path = new URL(req.url).pathname;
    server.timeout(req, path === "/env/action" || /^\/sessions\/[^/]+\/ask$/.test(path) ? 0 : 120);
    return handleSocketGuarded(req);
  },
});
chmodSync(sock, 0o600);
hub.socket = sock;

// The board app is built on the first page request and kept in memory (OMP_TEAM_BOARD_DEV=1: unminified, rebuilt on
// the next request after a client file changes; no HMR). It holds no data and goes through handleBoard's guards.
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
const handleBoardGuarded = guarded(hub, (h, req) => handleBoard(h, req, page));
function serveBoard(port: number): Bun.Server<undefined> {
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 60,
    fetch(req, server) {
      // The live feed stays open (it pings every 20 s); session starts may run a worktree setup; env actions may wait.
      const path = new URL(req.url).pathname;
      if (path === "/api/events" || path === "/api/sessions/start" || path === "/api/env/action") server.timeout(req, 0);
      return handleBoardGuarded(req);
    },
  });
}
let boardServer: Bun.Server<undefined>;
try {
  boardServer = serveBoard(hub.config?.boardPort ?? 7420);
} catch {
  boardServer = serveBoard(0); // configured port taken: any free one; board.url says which
}
hub.boardUrl = `http://127.0.0.1:${boardServer.port}/`;
writeFileSync(files.board, `${hub.boardUrl}\n`);

console.log(`${new Date().toISOString()} omp-team hub ${pkg.version} root=${root} socket=${sock} board=${hub.boardUrl}`);
if (hub.configError) console.error(`config: ${hub.configError}`);

let stopping = false;
const timer = setInterval(() => {
  hub.tick().catch((error: unknown) => console.error(new Date().toISOString(), "tick failed:", error));
}, TICK_MS);
hub.tick().catch((error: unknown) => console.error(new Date().toISOString(), "tick failed:", error));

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
