import { expect, test } from "bun:test";
import { Hub, OWNER_ACTOR } from "../src/hub/hub.ts";
import { fixtureRoot } from "./helpers.ts";
import { runFixture } from "./sdk-fixture.ts";

test("idle team turns run native omp maintenance before inference and batch inbox envelopes", () => runFixture("loop-runtime.ts"), 30000);

test("hold polls leave work pending but service interrupts and model changes", async () => {
  const hub = new Hub(fixtureRoot(), { persist: false });
  const { key } = hub.register({ sessionId: "review", role: "review", pid: process.pid });
  hub.send(OWNER_ACTOR, { to: ["review"], text: "later" });
  hub.setBusy(key, true);
  expect((await hub.poll(key, 0, undefined, undefined, true)).deliveries).toEqual([]);
  expect((await hub.poll(key, 1000, undefined, "old", true)).deliveries).toEqual([]);
  const pending = hub.poll(key, 1000, undefined, undefined, true);
  hub.controlSession("review", 1, "interrupt");
  expect((await pending).control).toBe("interrupt");
  expect((await hub.poll(key, 0)).deliveries[0].content).toContain("later");
});
