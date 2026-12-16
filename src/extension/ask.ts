import type { ExtensionAPI, ExtensionContext, ExtensionFormDialogResult, ExtensionUIContext, ExtensionUIDialogOptions } from "@oh-my-pi/pi-coding-agent";
import type {} from "@oh-my-pi/pi-coding-agent/tools/context"; // AgentToolContext augmentation
import { HubClient, HubError } from "../client/hub-client.ts";
import type { AskReply } from "../shared/protocol.ts";

export interface AskBinding {
  client: HubClient;
  key: () => string | undefined;
  signal: AbortSignal;
}

/** Keep one native presentation alive across hub restarts. A transport error is never an answer. */
export async function bridgeForm(binding: AskBinding, ui: ExtensionUIContext, html: string, options?: ExtensionUIDialogOptions): Promise<ExtensionFormDialogResult | undefined> {
  const id = crypto.randomUUID();
  const dismiss = new AbortController();
  const signal = AbortSignal.any([binding.signal, dismiss.signal, ...(options?.signal ? [options.signal] : [])]);
  signal.throwIfAborted();
  const result = Promise.withResolvers<{ board: boolean; answer?: ExtensionFormDialogResult }>();
  const abort = () => result.reject(new DOMException("Ask closed", "AbortError"));
  signal.addEventListener("abort", abort, { once: true });
  let path: string | undefined;
  let accepted = false;
  async function publish() {
    while (!signal.aborted) {
      const key = binding.key();
      if (!key) return;
      path = `/sessions/${encodeURIComponent(key)}/ask`;
      try {
        const reply = await binding.client.post<AskReply>(path, { id, html }, signal);
        if (signal.aborted) return;
        result.resolve({ board: true, answer: reply.action === "cancel" ? undefined : { data: reply.data, notes: reply.notes } });
        return;
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof HubError && error.status < 500 && error.status !== 409 && !(error.status === 404 && error.message.includes("unknown session key"))) {
          path = undefined;
          ui.notify(`team: ask available only in the terminal: ${error.message}`, "warning");
          return;
        }
        await Bun.sleep(HubClient.RETRY_MS);
      }
    }
  }
  try {
    const local = ui.formDialog!(html, { ...options, signal });
    local.then((answer) => result.resolve({ board: false, answer }), result.reject);
    void publish();
    const winner = await result.promise;
    accepted = winner.board;
    return winner.answer;
  } finally {
    signal.removeEventListener("abort", abort);
    dismiss.abort();
    if (path) await binding.client.post(`${path}/settle`, { id, accepted }, AbortSignal.timeout(2000)).catch(() => {});
  }
}

export function registerAsk(pi: ExtensionAPI, binding: (ctx: ExtensionContext) => AskBinding | undefined): void {
  const native = pi.getAllTools().find((tool) => tool.name === "ask");
  if (native?.sourceInfo.source !== "builtin") return;
  const { name, description, parameters } = native;
  pi.registerTool({
    name, description, parameters, label: "Ask", approval: "read", loadMode: "discoverable", strict: true,
    async execute(id, params, signal, onUpdate, ctx) {
      const bound = ctx.agent.kind === "sub" ? undefined : binding(ctx);
      const tool = ctx.toolContext;
      const ui = tool?.ui;
      const html = pi.pi.recoverAskHtml(params);
      if (!bound || !tool?.hasUI || !ui?.formDialog || html === undefined) {
        return ctx.invokeTool!(params as Record<string, unknown>, { signal, onUpdate });
      }
      const { sessionManager, modelRegistry, localProtocolOptions } = ctx;
      const ask = new pi.pi.AskTool({
        cwd: ctx.cwd, hasUI: tool.hasUI, modelRegistry, localProtocolOptions,
        settings: modelRegistry.mirrorInputs().settings ?? pi.pi.settings,
        getActiveModel: () => ctx.model,
        getSessionId: () => sessionManager.getSessionId(),
        getSessionFile: () => sessionManager.getSessionFile() ?? null,
        getArtifactsDir: () => sessionManager.getArtifactsDir(),
        getSessionSpawns: () => null,
        getPlanModeState: () => {
          const plan = ctx.sessionModes?.getState().plan;
          return plan?.status === "active" ? { enabled: true, planFilePath: plan.planFilePath ?? "local://PLAN.md" } : undefined;
        },
      });
      return ask.execute(id, { html }, signal, onUpdate, {
        ...tool, sessionManager, modelRegistry, model: ctx.model, localProtocolOptions,
        isIdle: ctx.isIdle, hasQueuedMessages: ctx.hasPendingMessages, abort: ctx.abort,
        ui: { ...ui, formDialog: (form, opts) => bridgeForm(bound, ui, form, opts) },
      });
    },
  });
}
