import assert from "node:assert/strict";
import { SessionManager } from "@oh-my-pi/pi-coding-agent";
import { HttpError } from "../src/hub/errors.ts";
import { OWNER_ACTOR } from "../src/hub/hub.ts";
import { hub, root, runtime, socket, until } from "./sdk-runtime.ts";

function history(tokens: number) {
  const manager = SessionManager.inMemory(root);
  let timestamp = Date.now() - 600000;
  for (let i = 0; i <= 50; i++) {
    const id = `read-${i}`;
    manager.appendMessage({ role: "user", content: `Inspect file ${i}`, timestamp: timestamp++ });
    const input = Math.floor(tokens * i / 50);
    manager.appendMessage({ role: "assistant", timestamp: timestamp++, api: "mock", provider: "mock", model: "mock-model",
      stopReason: i === 50 ? "stop" : "toolUse", content: i === 50 ? [{ type: "text", text: "done" }] : [{ type: "toolCall", name: "read", id, arguments: { path: id } }],
      usage: { input, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: input + 1, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    });
    if (i < 50) manager.appendMessage({ role: "toolResult", toolCallId: id, toolName: "read", timestamp: timestamp++, isError: false,
      content: [{ type: "text", text: `file ${i}\n` + "line ".repeat(Math.floor(tokens / 50)) }] });
  }
  return manager;
}

async function exercise(kind: "idle" | "threshold" | "below" | "experimental") {
  const idle = kind === "idle";
  const { session, model, events } = await runtime({
    manager: idle || kind === "threshold" ? history(idle ? 220000 : 191000) : undefined,
    settings: { compaction: { enabled: true, idleEnabled: idle, idleThresholdTokens: 200000, thresholdTokens: idle ? 300000 : 200000,
      idleMethodOrder: ["shake"], methodOrder: ["shake"], spotlightTargetTokens: 64000, asyncEnabled: false, experimentalContextManagement: kind === "experimental" } },
  });
  try {
    const before = session.getContextUsage()?.tokens ?? 0;
    if (idle) {
      assert.equal(session.getPendingColdCompaction()?.method, "shake");
      assert.equal(session.getPendingColdCompaction()?.targetTokens, 64000);
    }
    const enqueue = (kind: "ping" | "queue" | "wake", content: string) => hub.inbox.enqueue({ kind, content, to: { role: "review" } });
    if (kind === "threshold") {
      assert(before > 180000 && before < 200000, `unexpected starting usage ${before}`);
      enqueue("wake", "envelope-test " + "work ".repeat(205000 - before));
    } else {
      if (kind === "below") {
        enqueue("queue", "earlier-queue");
        await until(() => !hub.inbox.all().length);
        assert.equal(model.calls.length, 0);
      }
      hub.send(OWNER_ACTOR, { to: ["review"], text: "envelope-test" });
      if (kind === "below") {
        enqueue("ping", "second-ping");
        enqueue("queue", "extra-context");
        enqueue("wake", "last-wake");
      }
    }
    await until(() => model.calls.length > 0 && !session.isStreaming && !hub.inbox.all().length);
    assert.deepEqual(events, idle || kind === "threshold" ? [kind, "end", "inference"] : ["inference"]);
    assert.equal(session.getPendingColdCompaction(), undefined);
    const { messages, systemPrompt } = model.calls[0].context;
    const turns = messages.filter((m) => m.role === "user" && JSON.stringify(m.content).includes("envelope-test"));
    assert.equal(turns.length, 1);
    assert.equal(JSON.stringify(systemPrompt).split("# Team contract —").length, 2);
    if (idle) assert(JSON.stringify(messages).length < 900000, "old tool output still present");
    if (kind === "below") assert.match(JSON.stringify(messages), /earlier-queue.*envelope-test.*second-ping.*extra-context.*last-wake/);
  } finally { await session.dispose(); }
}

async function rejectedThenAdmitted() {
  const pending = Promise.withResolvers<void>();
  const { session, model } = await runtime({ expectedError: "preflight rejected", responses: [async () => { await pending.promise; return { content: ["done"] }; }] });
  const send = session.sendUserMessage.bind(session);
  const ack = hub.ack.bind(hub);
  let attempts = 0;
  let acks = 0;
  session.sendUserMessage = async (...args) => {
    if (++attempts === 1) throw new Error("preflight rejected");
    return send(...args);
  };
  hub.ack = (...args) => {
    if (++acks === 1) throw new HttpError(503, "ack unavailable");
    ack(...args);
  };
  try {
    hub.send(OWNER_ACTOR, { to: ["review"], text: "retry-test" });
    await until(() => attempts === 1);
    assert.equal(hub.inbox.all().length, 1);
    assert.equal(acks, 0);
    await until(() => !hub.inbox.all().length);
    assert.equal(attempts, 2);
    assert.equal(acks, 2);
    assert.equal(model.calls.length, 1);
    assert(session.isStreaming);
  } finally {
    pending.resolve();
    await until(() => !session.isStreaming);
    hub.ack = ack;
    await session.dispose();
  }
}

/** A real omp turn: pause ends it and holds the inbox, play starts a new turn with what waited. */
async function pausedThenPlayed() {
  const hang = (_: unknown, options?: { signal?: AbortSignal }) => {
    const { promise, reject } = Promise.withResolvers<{ content: string[] }>();
    options?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    return promise;
  };
  const { session, model } = await runtime({ responses: [hang, { content: ["resumed"] }] });
  try {
    hub.send(OWNER_ACTOR, { to: ["review"], text: "start-work" });
    await until(() => model.calls.length === 1 && session.isStreaming && !hub.inbox.all().length);
    hub.pause("review", 1);
    await until(() => !session.isStreaming);
    hub.send(OWNER_ACTOR, { to: ["review"], text: "while-paused" });
    await Bun.sleep(300);
    assert.equal(model.calls.length, 1);
    assert.equal(hub.inbox.all().length, 1);
    await hub.play("review", 1);
    await until(() => model.calls.length === 2 && !session.isStreaming && !hub.inbox.all().length);
    assert.match(JSON.stringify(model.calls[1]!.context.messages), /while-paused.*The owner resumed you/);
  } finally { await session.dispose(); }
}

/** A turn that ends on a model error shows on the board until play gets the session going again. */
async function failedThenPlayed() {
  const { session, model } = await runtime({ settings: { retry: { enabled: false } }, responses: [() => { throw new Error("model exploded"); }, { content: ["recovered"] }] });
  const problem = () => hub.who().sessions.find((s) => s.role === "review")?.problem;
  try {
    hub.send(OWNER_ACTOR, { to: ["review"], text: "start-work" });
    await until(() => problem()?.kind === "error" && !session.isStreaming);
    assert.match(problem()!.text, /model exploded/);
    await hub.play("review", 1);
    await until(() => model.calls.length === 2 && !session.isStreaming && !hub.inbox.all().length);
    assert.equal(problem(), undefined);
  } finally { await session.dispose(); }
}

try {
  await pausedThenPlayed();
  await failedThenPlayed();
  for (const kind of ["idle", "threshold", "below", "experimental"] as const) await exercise(kind);
  await rejectedThenAdmitted();
} finally { await socket.stop(true); }
