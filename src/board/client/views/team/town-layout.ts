// Town: the Isora office scene built from the board — a room per active board column with a desk per card waiting
// there, a home desk per crew slot, a lounge and an off-duty room with a bed per slot — plus the desk assignment and
// the command that puts each person where their session's state says. Pure (no React), so tests can load it.
import { type ActorCommand, type AssetRegistry, type Scene, type Vec2, type Vec3, createScene, createSceneBuilder, type SceneBuilder } from "@isora/core";
import type { BoardCard, CrewSlot } from "../../../../hub/hub.ts";
import type { WhoEntry } from "../../../../shared/protocol.ts";

const ROOM_W = 9;
const ROOM_H = 7;
/** Corridor between rooms. */
const GAP = 2;
const PER_ROW = 3;
export const DESKS_PER_ROOM = 4;
const HOME_COLS = 4;
const DESK_PITCH = 2.75;
const ROW_PITCH = 3;
const BEDS_PER_ROW = 3;
const BED_PITCH: Vec2 = [2.5, 3];

const PEOPLE = ["developer", "office-worker", "team-lead", "researcher", "casual", "student", "teacher", "traveler"].map((p) => `isora/people/${p}`);
const CHAIR_COLORS = ["#3b5bdb", "#7048e8", "#0ca678", "#f08c00", "#e64980", "#1098ad"];
const ROOM_FLOOR = "#e9e4da";
const CORRIDOR_FLOOR = "#cfd4dc";

export const HOME_ROOM = "desks";
export const LOUNGE_ROOM = "lounge";
export const OFF_ROOM = "off";

export interface RoomInfo {
  id: string;
  label: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Town {
  scene: Scene;
  rooms: RoomInfo[];
  /** Column room id → its desk chairs, by desk index. */
  deskChairs: Map<string, string[]>;
  /** Column room id → its desks, by desk index (labels go above them). */
  desks: Map<string, string[]>;
  /** Any object of a column-room desk (desk, monitor, keyboard, chair) → that desk. */
  deskOf: Map<string, { room: string; index: number }>;
  /** Chair id → where a person stands beside it when someone else sits there. */
  beside: Map<string, Vec2>;
  homeChair: Map<string, string>;
  bed: Map<string, string>;
  /** Where envelopes from the hub (cards, schedules, envs) start: the lounge door. */
  mailbox: Vec3;
}

export const personId = (label: string) => `agent-${label}`;
export const labelOfPerson = (id: string) => (id.startsWith("agent-") ? id.slice(6) : null);

function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

/** A desk with monitor, keyboard and a chair in front, as Isora's claude-office example lays it. */
function addDesk(b: SceneBuilder, x: number, y: number, color: string): { desk: string; parts: string[]; chair: string } {
  const desk = b.add("isora/office/desk", x, y);
  const monitor = b.add("isora/office/monitor", x + 0.75, y + 0.25, 0, { state: "code" });
  const keyboard = b.add("isora/office/keyboard", x + 0.76, y + 0.78, 0, { color });
  const chair = b.add("isora/office/chair", x + 0.75, y + 1, 180, { color });
  return { desk, parts: [desk, monitor, keyboard, chair], chair };
}

export function buildTown(registry: AssetRegistry, columns: { id: string; label: string }[], crew: string[], roleOf: (label: string) => string): Town {
  const columnRows = Math.max(1, Math.ceil(columns.length / PER_ROW));
  const homeRows = Math.max(1, Math.ceil(crew.length / HOME_COLS));
  const bedRows = Math.max(1, Math.ceil(crew.length / BEDS_PER_ROW));
  const homeW = HOME_COLS * DESK_PITCH + 2;
  const homeH = Math.max(ROOM_H, Math.ceil(1 + homeRows * ROW_PITCH));
  const offW = BEDS_PER_ROW * BED_PITCH[0] + 1.5;
  const offH = Math.max(ROOM_H, Math.ceil(1 + bedRows * BED_PITCH[1]));
  const bottomY = 1 + columnRows * (ROOM_H + GAP);
  const width = Math.ceil(Math.max(1 + PER_ROW * (ROOM_W + GAP), 1 + homeW + GAP + ROOM_W + GAP + offW + 1));
  const depth = Math.ceil(bottomY + Math.max(homeH, offH) + GAP);

  const rooms: RoomInfo[] = columns.map((c, r) => {
    const x0 = 1 + (r % PER_ROW) * (ROOM_W + GAP);
    const y0 = 1 + Math.floor(r / PER_ROW) * (ROOM_H + GAP);
    return { id: c.id, label: c.label, x0, y0, x1: x0 + ROOM_W, y1: y0 + ROOM_H };
  });
  const home: RoomInfo = { id: HOME_ROOM, label: "Desks — no card", x0: 1, y0: bottomY, x1: 1 + homeW, y1: bottomY + homeH };
  const loungeX = home.x1 + GAP;
  const lounge: RoomInfo = { id: LOUNGE_ROOM, label: "Lounge — idle", x0: loungeX, y0: bottomY, x1: loungeX + ROOM_W, y1: bottomY + ROOM_H };
  const offX = lounge.x1 + GAP;
  const off: RoomInfo = { id: OFF_ROOM, label: "Off duty — not running", x0: offX, y0: bottomY, x1: offX + offW, y1: bottomY + offH };
  const all = [...rooms, home, lounge, off];

  const scene = createScene({ id: "omp-team-town", name: "Team town", width, depth });
  const b = createSceneBuilder(scene, registry);
  const inRoom = (x: number, y: number) => all.some((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1);
  b.floor("isora/common/floor-tile", 0, 0, width, depth, (x, y) => (inRoom(x, y) ? ROOM_FLOOR : CORRIDOR_FLOOR));
  for (const r of all) {
    b.room(r.x0, r.y0, r.x1, r.y1, { window: "isora/common/wall-window", doors: [{ side: "south", at: r.x0 + Math.floor((r.x1 - r.x0) / 2) }] });
  }

  const deskChairs = new Map<string, string[]>();
  const desks = new Map<string, string[]>();
  const deskOf = new Map<string, { room: string; index: number }>();
  const beside = new Map<string, Vec2>();
  for (const r of rooms) {
    const chairs: string[] = [];
    const tops: string[] = [];
    [
      [1, 1],
      [5, 1],
      [1, 4],
      [5, 4],
    ].forEach(([dx, dy], index) => {
      const d = addDesk(b, r.x0 + dx!, r.y0 + dy!, CHAIR_COLORS[index % CHAIR_COLORS.length]!);
      chairs.push(d.chair);
      tops.push(d.desk);
      beside.set(d.chair, [r.x0 + dx! + 2.25, r.y0 + dy! + 1]);
      for (const id of d.parts) deskOf.set(id, { room: r.id, index });
    });
    deskChairs.set(r.id, chairs);
    desks.set(r.id, tops);
  }

  const homeChair = new Map<string, string>();
  crew.forEach((label, i) => {
    const d = addDesk(b, home.x0 + 1 + (i % HOME_COLS) * DESK_PITCH, home.y0 + 1 + Math.floor(i / HOME_COLS) * ROW_PITCH, CHAIR_COLORS[hash(roleOf(label)) % CHAIR_COLORS.length]!);
    homeChair.set(label, d.chair);
  });

  // Lounge: two sofas facing a coffee table on a rug, drinks along the back wall.
  const lx = lounge.x0;
  const ly = lounge.y0;
  b.add("isora/common/rug", lx + 0.5, ly + 2.75, 0, { color: "#d8c8b0" });
  b.add("isora/office/sofa", lx + 0.5, ly + 2.25, 0, { color: "#7048e8" });
  b.add("isora/office/coffee-table", lx + 1, ly + 3.5);
  b.add("isora/office/sofa", lx + 0.5, ly + 4.75, 180, { color: "#0ca678" });
  b.add("isora/office/kitchen-counter", lx + 4.5, ly);
  b.add("isora/common/water-dispenser", lx + 6.5, ly);
  b.add("isora/common/vending-machine", lx + 7.5, ly);
  b.add("isora/common/plant", lx + ROOM_W - 0.75, ly + ROOM_H - 0.75);

  // Off duty: a bed per slot; everyone starts asleep in theirs.
  const bed = new Map<string, string>();
  crew.forEach((label, i) => {
    const id = b.add("isora/office/bed", off.x0 + 0.5 + (i % BEDS_PER_ROW) * BED_PITCH[0], off.y0 + 0.5 + Math.floor(i / BEDS_PER_ROW) * BED_PITCH[1], 0, {
      color: CHAIR_COLORS[i % CHAIR_COLORS.length],
    });
    bed.set(label, id);
    b.sit(PEOPLE[hash(roleOf(label)) % PEOPLE.length]!, id, 0, { id: personId(label), name: label });
  });

  const door = lounge.x0 + Math.floor(ROOM_W / 2);
  return { scene, rooms: all, deskChairs, desks, deskOf, beside, homeChair, bed, mailbox: [door + 0.5, lounge.y1 + 0.5, 0] };
}

/** Room id → card id per desk (null: free). */
export type DeskMap = Map<string, (string | null)[]>;

/**
 * Seats cards at the column rooms' desks: a card that waits on someone (or that a live agent is on) gets a desk in its
 * column's room. Seated cards keep their desk; new ones take the lowest free desk, agents' cards first, then oldest.
 * Returns `prev` itself when nothing changed.
 */
export function assignDesks(prev: DeskMap, rooms: { id: string }[], cards: BoardCard[], liveFocus: Set<string>): DeskMap {
  const next: DeskMap = new Map();
  let changed = prev.size !== rooms.length;
  for (const room of rooms) {
    const wanted = cards.filter((c) => c.column === room.id && (c.next !== null || liveFocus.has(c.id)));
    const ids = new Set(wanted.map((c) => c.id));
    const before = prev.get(room.id) ?? [];
    const seats = Array.from({ length: DESKS_PER_ROOM }, (_, i) => (before[i] && ids.has(before[i]!) ? before[i]! : null));
    const seated = new Set(seats.filter(Boolean));
    const queue = wanted
      .filter((c) => !seated.has(c.id))
      .sort((a, b) => Number(liveFocus.has(b.id)) - Number(liveFocus.has(a.id)) || a.at.localeCompare(b.at));
    for (let i = 0; i < seats.length && queue.length; i++) if (seats[i] === null) seats[i] = queue.shift()!.id;
    if (!changed) changed = seats.some((s, i) => s !== (before[i] ?? null));
    next.set(room.id, seats);
  }
  return changed ? next : prev;
}

/** Where a person goes for their session's state. */
export function commandFor(slot: CrewSlot, info: { live?: WhoEntry; pending: number }, chairOfCard: (id: string) => string | undefined, town: Town): ActorCommand {
  const home = town.homeChair.get(slot.label)!;
  if (!info.live) return { type: "do", spot: town.bed.get(slot.label)!, activity: "sleep", orElse: { type: "do", activity: "rest" } };
  if (info.live.busy) {
    const chair = slot.focus ? chairOfCard(slot.focus) : undefined;
    if (!chair) return { type: "do", spot: home };
    return { type: "do", spot: chair, orElse: { type: "go", to: town.beside.get(chair)! } };
  }
  if (info.pending > 0) return { type: "do", spot: home, activity: "read" };
  return { type: "do", activity: "rest", orElse: { type: "do", activity: "drink", orElse: { type: "do", spot: home, activity: "rest" } } };
}
