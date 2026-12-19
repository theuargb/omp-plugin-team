import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ConfigError, parseConfig } from "../src/config/load.ts";
import { presetFile, STARTER, starterConfig } from "./helpers.ts";

describe("config", () => {
  test("board.port is gone: the machine hub owns the board port", () => {
    const text = readFileSync(STARTER, "utf8").replace('"board": {', '"board": { "port": 7420,');
    expect(() => parseConfig(text)).toThrow(ConfigError);
    expect(() => parseConfig(text)).toThrow(/board/);
  });

  test("starter config loads", () => {
    const config = starterConfig();
    expect([...config.roles.keys()]).toEqual(["director", "implementer", "review", "qa", "business", "insights", "upstream", "deploy"]);
    expect(config.instanceLimit("implementer")).toBe(3);
    expect(config.roleOfPrefix.get("BF")).toBe("business");
    expect(config.statuses).toHaveLength(15);
  });

  for (const preset of ["small", "solo"]) {
    test(`${preset} preset loads`, () => {
      const text = readFileSync(presetFile(preset), "utf8");
      expect(parseConfig(text).roles.size).toBeGreaterThan(1);
    });
  }

  test("a transition naming an unknown status fails with its path", () => {
    const text = readFileSync(STARTER, "utf8").replace('"to": ["changes", "fixed"]', '"to": ["changes", "merged"]');
    expect(() => parseConfig(text)).toThrow(ConfigError);
    expect(() => parseConfig(text)).toThrow(/transitions\[\d+\]\.to\[1\]: unknown status "merged"/);
  });

  test("policy rules are cross-checked", () => {
    const base = readFileSync(STARTER, "utf8");
    const withRule = (rule: string) => base.replace('"policy": [', `"policy": [ ${rule},`);
    expect(() => parseConfig(withRule('{ "match": "(", "lock": "machine-heavy" }'))).toThrow(/policy\[0\]\.match: invalid regex/);
    expect(() => parseConfig(withRule('{ "match": "x", "lock": "nope" }'))).toThrow(/policy\[0\]\.lock: unknown resource "nope"/);
    expect(() => parseConfig(withRule('{ "match": "x" }'))).toThrow(/policy\[0\]: a rule needs allow, mainOnly or lock/);
    expect(() => parseConfig(withRule('{ "match": "x", "allow": ["ghost"] }'))).toThrow(/policy\[0\]\.allow\[0\]: unknown role "ghost"/);
  });

  test("environments are cross-checked", () => {
    const base = readFileSync(STARTER, "utf8");
    const withEnv = (body: string, text = base) => text.replace('"environments": {', `"environments": { "x": ${body},`);
    const svc = (extra = "") => `"a": { "start": "sleep 1"${extra} }`;
    expect(() => parseConfig(withEnv(`{ "services": { ${svc(', "dependsOn": ["b"]')} } }`))).toThrow(/environments\.x\.services\.a\.dependsOn: unknown "b"/);
    expect(() =>
      parseConfig(withEnv(`{ "services": { ${svc(', "dependsOn": ["b"]')}, "b": { "start": "x", "dependsOn": ["a"] } } }`)),
    ).toThrow(/dependency cycle: a → b → a/);
    expect(() => parseConfig(withEnv(`{ "services": { ${svc(', "detached": true, "stop": "x"')} } }`))).toThrow(/a detached service needs check and stop/);
    expect(() => parseConfig(withEnv(`{ "services": { ${svc(', "startLock": "nope"')} } }`))).toThrow(/services\.a\.startLock: unknown resource "nope"/);
    expect(() => parseConfig(withEnv(`{ "services": { ${svc()} }, "access": { "run:nope": ["qa"] } }`))).toThrow(/access\.run:nope: unknown task "nope"/);
    const noWorktrees = base.replaceAll('"worktree": true, ', "");
    expect(() => parseConfig(withEnv(`{ "copies": "per-worktree", "services": { ${svc()} } }`, noWorktrees))).toThrow(
      /environments\.x\.copies: "per-worktree" needs a role with worktree: true/,
    );
  });

  test("schedules are cross-checked", () => {
    const base = readFileSync(STARTER, "utf8");
    const withSchedule = (body: string) => base.replace('"schedules": {', `"schedules": { "x": ${body},`);
    expect(() => parseConfig(withSchedule('{ "role": "nope", "cron": "0 1 * * *", "prompt": "p" }'))).toThrow(/schedules\.x\.role: unknown role "nope"/);
    expect(() => parseConfig(withSchedule('{ "role": "qa", "cron": "0 1 * *", "prompt": "p" }'))).toThrow(/schedules\.x\.cron: cron: expected 5 fields/);
    expect(() => parseConfig(withSchedule('{ "role": "qa", "cron": "0 0 30 2 *", "prompt": "p" }'))).toThrow(/schedules\.x\.cron: cron: never fires/);
    expect(() => parseConfig(withSchedule('{ "role": "owner", "cron": "0 1 * * *", "prompt": "p" }'))).toThrow(/schedules\.x\.role/);
  });

  test("a role's model and effort are checked and compiled", () => {
    const base = readFileSync(STARTER, "utf8");
    const qa = (extra: string) => base.replace('"tag": "QA",', `"tag": "QA", ${extra}`);
    const def = parseConfig(qa('"model": "anthropic/claude-x", "effort": "high",')).roles.get("qa")!;
    expect(def).toMatchObject({ model: "anthropic/claude-x", effort: "high" });
    expect(parseConfig(qa('"model": "@slow",')).roles.get("qa")!.model).toBe("@slow");
    expect(() => parseConfig(qa('"model": "opus",'))).toThrow(/<provider>\/<id>/);
    expect(() => parseConfig(qa('"model": "@slow/x",'))).toThrow(ConfigError);
    expect(() => parseConfig(qa('"effort": "huge",'))).toThrow(ConfigError);
  });

  test("owner is reserved", () => {
    const text = readFileSync(STARTER, "utf8").replace('"director": { "tag"', '"owner": { "tag"');
    expect(() => parseConfig(text)).toThrow(/"owner" is reserved/);
  });

  test("JSONC syntax errors report line and column", () => {
    expect(() => parseConfig('{ "version": 1,, }', "team.jsonc")).toThrow(/team\.jsonc:1:\d+ /);
  });
});
