import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandSegments, decide, lockCommand, type PolicyActor } from "../src/policy/policy.ts";
import { starterConfig } from "./helpers.ts";

const config = starterConfig();
const actor = (role: string, sub = false): PolicyActor => ({ role, instance: 1, label: role, sub });
const CLI = join(import.meta.dir, "..", "src", "cli.ts");

describe("machine policy (starter preset)", () => {
  test("segments drop env assignments and wrappers", () => {
    expect(commandSegments("FOO=1 timeout 60 pnpm build && echo ok | tee x")).toEqual(["pnpm build", "echo ok", "tee x"]);
  });

  test("only deploy's main session changes Cloudflare", () => {
    const blocked = decide(config, actor("implementer"), "wrangler deploy");
    expect(blocked.action).toBe("block");
    if (blocked.action === "block") expect(blocked.reason).toContain("Only 🏗️ DEPLOY");
    if (blocked.action === "block") expect(blocked.reason).toContain("(policy[1])");
    expect(decide(config, actor("deploy"), "wrangler deploy")).toEqual({ action: "allow" });
    expect(decide(config, actor("deploy", true), "wrangler deploy").action).toBe("block");
    expect(decide(config, actor("implementer"), "wrangler deploy --dry-run")).toEqual({ action: "allow" });
  });

  test("heavy commands run under the machine lock", () => {
    expect(decide(config, actor("implementer"), "pnpm --filter app build")).toEqual({ action: "lock", resources: ["machine-heavy"] });
    expect(decide(config, actor("implementer"), "cd app && pnpm typecheck")).toEqual({ action: "lock", resources: ["machine-heavy"] });
  });

  test("the owner is never blocked but still queues", () => {
    expect(decide(config, actor("owner"), "wrangler deploy")).toEqual({ action: "allow" });
    expect(decide(config, actor("owner"), "pnpm build")).toEqual({ action: "lock", resources: ["machine-heavy"] });
  });

  test("a wrapped command is checked by what it runs", () => {
    expect(decide(config, actor("implementer"), "omp-team lock machine-heavy -- wrangler deploy").action).toBe("block");
  });

  test("lockCommand survives quotes in the command", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omp-team-lockcmd-"));
    const wrapped = lockCommand([{ resource: "r", dir, capacity: 1 }], "implementer#1", dir, `echo 'it'"'"'s'`, process.execPath, CLI);
    const proc = Bun.spawn(["bash", "-c", wrapped], { stdout: "pipe", stderr: "pipe" });
    expect(await proc.exited).toBe(0);
    expect((await new Response(proc.stdout).text()).trim()).toBe("it's");
  });
});
