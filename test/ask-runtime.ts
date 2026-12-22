import assert from "node:assert/strict";
import type { ExtensionFormDialogResult } from "@oh-my-pi/pi-coding-agent";
import { createNoOpUIContext } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/noop-ui-context";
import { OWNER_ACTOR } from "../src/hub/hub.ts";
import { guarded, handleBoardRequest } from "../src/hub/server.ts";
import type { AskDecision, BoardAsk } from "../src/shared/protocol.ts";
import { daemon, hub, restartHub, root, runtime, socket, until } from "./sdk-runtime.ts";

const board = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: guarded((r) => handleBoardRequest(daemon, r, async () => new Response())) });
const project = daemon.byRoot(root)!.id;
const submit = async (ask: BoardAsk, decision: AskDecision) => {
  const response = await fetch(`${board.url}api/p/${project}/asks/${ask.id}/answer`, { method: "POST", headers: { origin: board.url.origin }, body: JSON.stringify(decision) });
  assert.equal(response.status, 200, await response.text());
};
const simple = '<form><label>Which?<input name="answer" value="default"></label></form>';
const choice = `<form><fieldset><legend>Colour?</legend><label><input type="radio" name="color" value="r" checked>Red</label><label><input type="radio" name="color" value="b" disabled>Blue</label></fieldset>
<label><input type="checkbox" name="tools" value="a">A</label><label><input type="checkbox" name="tools" value="b">B</label>
<select multiple name="list"><option>X</option><option>Y</option></select><input type="number" name="count"><textarea name="memo"></textarea></form>`;
const deck = '<form><booldeck><card name="a">Keep A</card><card name="b">Keep B</card><card name="c">Keep C</card></booldeck></form>';

const cases = ["choice", "deck", "local", "timeout", "cancel", "interrupt", "stop", "steer", "invalid", "rebind", "unbound"] as const;
async function exercise(kind: typeof cases[number]) {
  const html = kind === "choice" ? choice : kind === "deck" ? deck : kind === "invalid" ? "<form>nothing</form>" : simple;
  const local = Promise.withResolvers<ExtensionFormDialogResult | undefined>();
  const ui = createNoOpUIContext(() => false);
  let dialogs = 0;
  let dismissed = false;
  let timeout: number | undefined;
  ui.notify = (message, level) => { if (level !== "info") console.error(message); };
  ui.formDialog = (_, options) => {
    dialogs++;
    timeout = options?.timeout;
    options?.signal?.addEventListener("abort", () => { dismissed = true; local.resolve(undefined); }, { once: true });
    return local.promise;
  };
  if (kind === "unbound") delete process.env.OMP_TEAM_ROLE;
  const { session, model, events } = await runtime({ ui, settings: { ask: { notify: "off", timeout: 30 } }, responses: [
    { content: [{ type: "toolCall", id: "ask-test", name: "ask", arguments: { html } }] },
  ] });
  try {
    if (kind === "unbound") {
      const run = session.prompt("ask locally");
      await until(() => dialogs === 1);
      assert.deepEqual((await hub.board()).asks, []);
      local.resolve({ data: { answer: "local" } });
      await run;
    } else {
      hub.send(OWNER_ACTOR, { to: ["review"], text: "open a question" });
      if (kind === "invalid") {
        await until(() => model.calls.length === 2 && !session.isStreaming);
        assert.equal(dialogs, 0);
        assert.deepEqual((await hub.board()).asks, []);
        return;
      }
      await until(() => !!hub.sessions.instance("review", 1)?.ask || (model.calls.length > 0 && !session.isStreaming));
      const [ask] = (await hub.board()).asks;
      assert(ask, JSON.stringify(model.calls[1]?.context.messages.at(-1)));
      assert.equal(dialogs, 1);
      assert.equal(ask.label, "review");
      assert.equal(timeout, 30000);
      await until(() => !hub.inbox.all().length && !!hub.sessions.instance("review", 1)?.busy);
      if (kind === "choice") {
        await submit(ask, { action: "submit", inputs: [
          { kind: "choice", checked: [0], notes: [{ index: 0, text: "because" }] }, { kind: "choice", checked: [1], other: "extra" },
          { kind: "choice", checked: [1] }, { kind: "text", text: "21" }, { kind: "text", text: "free text" },
        ] });
      } else if (kind === "deck") {
        await submit(ask, { action: "submit", inputs: [{ kind: "card", verdict: true }, { kind: "card", verdict: false }, { kind: "card", verdict: null, note: "skipped" }] });
      } else if (kind === "cancel") await submit(ask, { action: "cancel" });
      else if (kind === "interrupt" || kind === "stop") hub.controlSession("review", 1, kind);
      else if (kind === "steer") await session.steer("move on");
      else if (kind === "rebind") {
        restartHub();
        await until(() => !!hub.sessions.instance("review", 1)?.ask);
        assert.equal((await hub.board()).asks[0].id, ask.id);
        assert.equal(dialogs, 1);
        await submit(ask, { action: "submit", inputs: [{ kind: "text", text: "rebound" }] });
      } else {
        if (kind === "local") {
          hub.send(OWNER_ACTOR, { to: ["review"], text: "aside while waiting" });
          await until(() => !hub.inbox.all().length);
          assert.equal((await hub.board()).asks[0].id, ask.id);
          assert.equal(dismissed, false);
        }
        local.resolve({ data: { answer: kind }, timedOut: kind === "timeout" });
      }
      await until(() => !session.isStreaming && !hub.sessions.instance("review", 1)?.ask);
      assert(dismissed);
      if (kind === "cancel" || kind === "interrupt" || kind === "stop") {
        if (kind === "stop") assert(events.includes("shutdown"));
        assert.equal(model.calls.length, 1);
        return;
      }
    }
    assert.equal(model.calls.length, 2, kind);
    const tools = model.calls[1].context.messages.filter((m) => m.role === "toolResult" && m.toolName === "ask");
    assert.equal(tools.length, 1);
    assert(tools[0].role === "toolResult");
    const result = tools[0].content.map((c) => c.type === "text" ? c.text : "").join("");
    if (kind === "choice") {
      assert.match(result, /"color": "r"/);
      assert.match(result, /"tools": \[\s*"b",\s*"extra"/);
      assert.match(result, /"list": \[\s*"Y"/);
      assert.match(result, /"count": 21/);
      assert.match(result, /free text/);
      assert.match(result, /because/);
    } else if (kind === "deck") {
      assert.match(result, /"a": true/);
      assert.match(result, /"b": false/);
      assert.doesNotMatch(result, /"c":/);
      assert.match(result, /skipped/);
    } else if (kind === "steer") assert.match(result, /interrupt/i);
    else assert(result.includes(kind === "unbound" ? "local" : kind === "rebind" ? "rebound" : kind), result);
  } finally {
    local.resolve(undefined);
    await session.dispose();
  }
}
try {
  for (const kind of cases) await exercise(kind);
} finally { await socket.stop(true); await board.stop(true); }
