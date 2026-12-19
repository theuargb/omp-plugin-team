import { mkdirSync } from "node:fs";
import { createMockModel, type MockHandler } from "@oh-my-pi/pi-ai/providers/mock";
import { createAgentSession, SessionManager, Settings, type ExtensionUIContext } from "@oh-my-pi/pi-coding-agent";
import { initializeExtensions } from "@oh-my-pi/pi-coding-agent/modes/runtime-init";
import pkg from "../package.json";
import ompTeam from "../src/extension/index.ts";
import { Daemon } from "../src/hub/daemon.ts";
import { Hub } from "../src/hub/hub.ts";
import { guarded, handleDaemonSocket } from "../src/hub/server.ts";
import { socketPath, teamHome } from "../src/shared/paths.ts";

export const root = process.cwd();
mkdirSync(teamHome(), { recursive: true });
export const daemon = new Daemon({ version: pkg.version });
const makeHub = () => {
  const made = new Hub(root, { persist: false, version: pkg.version });
  daemon.add(made);
  return made;
};
export let hub = makeHub();
const listen = () => Bun.serve({ unix: socketPath(), fetch: guarded((r) => handleDaemonSocket(daemon, r)) });
export let socket = listen();

export function restartHub() {
  void socket.stop(true);
  hub = makeHub();
  socket = listen();
}

export async function until(ready: () => boolean) {
  const deadline = Date.now() + 7000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${ready}`);
    await Bun.sleep(10);
  }
}

export async function runtime(options: { manager?: SessionManager; settings?: Record<string, unknown>; ui?: ExtensionUIContext; responses?: MockHandler[]; expectedError?: string } = {}) {
  const events: string[] = [];
  const model = createMockModel({ contextWindow: 400000, responses: options.responses, handler: { content: ["done"] } });
  const { session, setToolUIContext } = await createAgentSession({
    cwd: root, extensions: [ompTeam], disableExtensionDiscovery: true, enableMCP: false, enableLsp: false, enableIrc: false,
    noContextFiles: true, skipPythonPreflight: true, sessionManager: options.manager ?? SessionManager.inMemory(root),
    settings: Settings.isolated(options.settings), model, hasUI: !!options.ui, toolNames: options.ui ? ["ask"] : [],
  });
  session.modelRegistry.registerProvider("mock", { apiKey: "mock" });
  session.agent.streamFn = (...args) => {
    events.push("inference");
    return model.stream(...args);
  };
  session.subscribe((event) => {
    if (event.type === "auto_compaction_start") events.push(event.reason);
    if (event.type === "auto_compaction_end") events.push("end");
  });
  if (options.ui) setToolUIContext(options.ui, true);
  const fail = (error: unknown) => { console.error(error); process.exit(1); };
  await initializeExtensions(session, {
    uiContext: options.ui, reportRuntimeError: fail,
    onShutdown: () => { events.push("shutdown"); void session.abort(); },
    reportSendError: (_, error) => { if (error.message !== options.expectedError) fail(error); },
  });
  return { session, model, events };
}
