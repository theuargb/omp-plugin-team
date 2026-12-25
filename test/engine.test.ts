import { describe, expect, test } from "bun:test";
import { planComment, planCreate, planMove, planUpdate, resolvePrefix } from "../src/workflow/engine.ts";
import type { Card } from "../src/workflow/types.ts";
import { PLAN, starterConfig } from "./helpers.ts";

const config = starterConfig();
const card = (id: string, status: string, extra: Partial<Card> = {}): Card => ({ id, title: "t", status, by: "director", at: "2026-12-01T10:00:00Z", ...extra });
const implementer = { role: "implementer", instance: 2 };

describe("engine", () => {
  test("implementer takes an open card: stamps by, at, actors", () => {
    const next = planMove(config, implementer, card("T-0001", "open", { checklist: PLAN }), "in-progress", "taking it");
    expect(next.status).toBe("in-progress");
    expect(next.by).toBe("implementer");
    expect(next.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(next.note).toBe("taking it");
    expect(next.actors).toEqual({ implementer: 2 });
  });

  test("implementer may not mark handed-off work fixed; the error lists what it may do", () => {
    expect(() => planMove(config, implementer, card("T-0001", "handed-off"), "fixed", "done")).toThrow(
      "team: implementer may not move T-0001 from handed-off to fixed. You may move it to: nothing.",
    );
    expect(() => planMove(config, implementer, card("T-0001", "open"), "fixed", "x")).toThrow(/You may move it to: in-progress\./);
  });

  test("implementer takes only unassigned cards or its own", () => {
    expect(planMove(config, implementer, card("T-0001", "open", { assignee: "implementer", checklist: PLAN }), "in-progress", "mine").status).toBe("in-progress");
    expect(() => planMove(config, implementer, card("T-0006", "open", { assignee: "deploy" }), "in-progress", "e2e")).toThrow(
      /implementer may not move T-0006 from open to in-progress/,
    );
  });

  test("a blank note is refused", () => {
    expect(() => planMove(config, implementer, card("T-0001", "open"), "in-progress", "  ")).toThrow("team: a status change needs a note (why)");
  });

  test("business verifies its own BF card, not an INS card", () => {
    const business = { role: "business", instance: 1 };
    expect(planMove(config, business, card("BF-0001", "fixed"), "verified", "checked").status).toBe("verified");
    expect(() => planMove(config, business, card("INS-0001", "fixed"), "verified", "checked")).toThrow(/business may not move INS-0001/);
  });

  test("deploy finishes only cards assigned to it", () => {
    const deploy = { role: "deploy", instance: 1 };
    expect(planMove(config, deploy, card("T-0001", "in-progress", { assignee: "deploy" }), "fixed", "rolled out").status).toBe("fixed");
    expect(() => planMove(config, deploy, card("T-0001", "in-progress"), "fixed", "rolled out")).toThrow(/deploy may not move/);
  });

  test("director files design cards only with flow product", () => {
    const director = { role: "director", instance: 1 };
    expect(() => planCreate(config, director, { title: "idea", status: "design" }, "T-0002")).toThrow(/may not file cards as design/);
    const ok = planCreate(config, director, { title: "idea", status: "design", flow: "product" }, "T-0002");
    expect(ok).toMatchObject({ id: "T-0002", status: "design", flow: "product", by: "director", actors: { director: 1 } });
  });

  test("review assigns a QA card but may not edit its title", () => {
    const review = { role: "review", instance: 1 };
    const qa = card("QA-0003", "open");
    expect(planUpdate(config, review, qa, { assignee: "implementer" }, [], "implementer — ui bug").assignee).toBe("implementer");
    expect(() => planUpdate(config, review, qa, { title: "new" })).toThrow("team: only qa edits title on QA-0003");
  });

  test("prefix defaults to the role's only prefix; foreign prefixes are refused", () => {
    expect(resolvePrefix(config, { role: "qa", instance: 1 }, undefined)).toBe("QA");
    expect(() => resolvePrefix(config, { role: "qa", instance: 1 }, "BF")).toThrow(/qa files cards as QA, not BF/);
    expect(() => resolvePrefix(config, { role: "implementer", instance: 1 }, undefined)).toThrow(/may not file cards/);
  });

  test("comments validate recipients and record the instance of multi-instance roles", () => {
    const next = planComment(config, implementer, card("T-0001", "open"), "question", ["review", "implementer#3", "owner"]);
    expect(next.comments?.at(-1)).toMatchObject({ by: "implementer", byInstance: 2, to: ["review", "implementer#3", "owner"] });
    expect(() => planComment(config, implementer, card("T-0001", "open"), "q", ["implementer#4"])).toThrow(/unknown recipient implementer#4/);
    expect(() => planComment(config, implementer, card("T-0001", "open"), "q", ["nobody"])).toThrow(/unknown recipient nobody/);
  });

  test("the owner may make any move", () => {
    const next = planMove(config, { role: "owner", instance: 0 }, card("R-0001", "fixed"), "paused", "hold");
    expect(next.by).toBe("owner");
    expect(next.actors).toBeUndefined();
  });
});
