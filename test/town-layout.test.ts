// The Town scene: a lint-clean office for a real-sized crew, stable desk seating, and where each state sends a person.
import { describe, expect, test } from "bun:test";
import { common } from "@isora/assets/common";
import { office } from "@isora/assets/office";
import { people } from "@isora/assets/people";
import { createRegistry, lintScene } from "@isora/core";
import type { BoardCard, CrewSlot } from "../src/hub/hub.ts";
import type { WhoEntry } from "../src/shared/protocol.ts";
import { assignDesks, buildTown, commandFor } from "../src/board/client/views/team/town-layout.ts";

const registry = createRegistry([common, office, people]);
const COLUMNS = ["design", "open", "work", "review", "accept", "done"].map((id) => ({ id, label: id }));
const CREW = ["director", "implementer#1", "implementer#2", "implementer#3", "review", "qa", "business", "insights", "upstream", "deploy"];
const roleOf = (label: string) => label.split("#")[0]!;
const town = buildTown(registry, COLUMNS, CREW, roleOf);

const card = (id: string, column: string, next: string | null, at = "2026-12-01T10:00:00Z") => ({ id, column, next, at }) as BoardCard;
const slot = (label: string, focus?: string): CrewSlot => ({ label, role: roleOf(label), instance: 1, focus });
const live = (busy: boolean): WhoEntry => ({ label: "x", role: "x", instance: 1, pid: 1, busy, pending: 0 });

describe("town layout", () => {
  test("the office for six columns and ten slots has no layout errors and a home desk and bed per slot", () => {
    expect(lintScene(town.scene, registry).filter((i) => i.severity === "error")).toEqual([]);
    for (const label of CREW) {
      expect(town.homeChair.has(label)).toBe(true);
      expect(town.bed.has(label)).toBe(true);
    }
    expect(town.deskChairs.get("review")).toHaveLength(4);
  });

  test("seated cards keep their desk, new ones take the lowest free desk, overflow stays unseated", () => {
    const rooms = [{ id: "review" }];
    const first = assignDesks(new Map(), rooms, [card("A", "review", "review"), card("B", "review", "review", "2026-12-01T11:00:00Z")], new Set());
    expect(first.get("review")).toEqual(["A", "B", null, null]);
    expect(assignDesks(first, rooms, [card("A", "review", "review"), card("B", "review", "review", "2026-12-01T11:00:00Z")], new Set())).toBe(first);

    const cards = [card("B", "review", "review"), card("C", "review", "review"), card("D", "review", null), card("E", "review", "review"), card("F", "review", "review")];
    const next = assignDesks(first, rooms, cards, new Set(["D"]));
    // B stays at 1; A left; D (an agent's card) seats before the older C, E, F; F does not fit.
    expect(next.get("review")).toEqual(["D", "B", "C", "E"]);
  });

  test("each session state sends the person to its place", () => {
    const chair = town.deskChairs.get("review")![0]!;
    const chairOf = (id: string) => (id === "R-1" ? chair : undefined);
    const home = town.homeChair.get("review")!;
    expect(commandFor(slot("review"), { pending: 0 }, chairOf, town)).toEqual({
      type: "do",
      spot: town.bed.get("review")!,
      activity: "sleep",
      orElse: { type: "do", activity: "rest" },
    });
    expect(commandFor(slot("review", "R-1"), { live: live(true), pending: 0 }, chairOf, town)).toEqual({
      type: "do",
      spot: chair,
      orElse: { type: "go", to: town.beside.get(chair)! },
    });
    expect(commandFor(slot("review", "X-9"), { live: live(true), pending: 0 }, chairOf, town)).toEqual({ type: "do", spot: home });
    expect(commandFor(slot("review"), { live: live(false), pending: 2 }, chairOf, town)).toEqual({ type: "do", spot: home, activity: "read" });
    expect(commandFor(slot("review"), { live: live(false), pending: 0 }, chairOf, town)).toEqual({
      type: "do",
      activity: "rest",
      orElse: { type: "do", activity: "drink", orElse: { type: "do", spot: home, activity: "rest" } },
    });
  });
});
