// The crew as an Isora isometric office (see town-layout.ts): people walk to the desk of the card they work on, sit at
// their home desk, rest in the lounge or sleep off duty, with name tags, desk labels and envelopes flying to recipients.
import { common } from "@isora/assets/common";
import { office } from "@isora/assets/office";
import { people } from "@isora/assets/people";
import { createRegistry, type Rotation, type Vec2 } from "@isora/core";
import { HullOutline, IsoScene, type SceneOverlay, useActorCommands, useBehaviorPlayback } from "@isora/react";
import { useNavigate } from "@tanstack/react-router";
import { Maximize2Icon, RotateCcwIcon, RotateCwIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { BoardData, CrewSlot } from "@/api.ts";
import { Button } from "@/components/ui/button";
import { useNow } from "@/shell/Time.tsx";
import { FRESH_MS, addressedTo } from "./CrewChip.tsx";
import { slotInfo } from "./RoleTile.tsx";
import { type DeskMap, DESKS_PER_ROOM, assignDesks, buildTown, commandFor, labelOfPerson, personId } from "./town-layout.ts";

const registry = createRegistry([common, office, people]);
/** Envelopes fly for FLY_MS and are drawn until ENVELOPE_MS after the message. */
const FLY_MS = 3000;
const ENVELOPE_MS = 6000;

type Tone = "working" | "idle" | "inbox" | "off";
const TONE_FILL: Record<Tone, string> = { working: "fill-primary", idle: "fill-ok", inbox: "fill-warn", off: "fill-muted-foreground" };

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 6;
/** Pixels a press must move before it pans instead of clicking. */
const DRAG_PX = 4;
const ROTATION_KEY = "town-rotation";

interface View {
  zoom: number;
  x: number;
  y: number;
}
const FIT: View = { zoom: 1, x: 0, y: 0 };

/**
 * Wheel zooms around the pointer, a drag pans, a double click zooms in, corner buttons rotate/zoom/fit. A CSS transform
 * on the scene: Isora maps clicks through getScreenCTM, which includes it, so people and desks stay clickable.
 */
function PanZoom({ rotation, onRotate, children }: { rotation: Rotation; onRotate: (r: Rotation) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(FIT);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  /** Last pan ended over the scene: swallow its click. */
  const panned = useRef(false);

  const zoomAt = (factor: number, px?: number, py?: number) =>
    setView((v) => {
      const rect = box.current!.getBoundingClientRect();
      const ax = px ?? rect.width / 2;
      const ay = py ?? rect.height / 2;
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
      const k = zoom / v.zoom;
      return { zoom, x: ax - (ax - v.x) * k, y: ay - (ay - v.y) * k };
    });

  // React's onWheel is passive: preventDefault (no page scroll) needs a native listener.
  useEffect(() => {
    const el = box.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const rotate = (step: 90 | -90) => onRotate((((rotation + step) % 360) + 360) % 360 as Rotation);

  return (
    <div
      ref={box}
      className="relative h-full min-h-[480px] w-full cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing"
      onPointerDown={(e) => {
        // Some engines fire no click after a captured drag: never let a stale pan swallow a later click.
        panned.current = false;
        if (e.button !== 0 || (e.target as Element).closest("[data-town-controls]")) return;
        drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) < DRAG_PX) return;
        if (!d.moved) {
          d.moved = true;
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
      }}
      onPointerUp={() => {
        panned.current = !!drag.current?.moved;
        drag.current = null;
      }}
      onPointerCancel={() => (drag.current = null)}
      onClickCapture={(e) => {
        if (!panned.current) return;
        panned.current = false;
        e.stopPropagation();
      }}
      onDoubleClick={(e) => {
        if ((e.target as Element).closest("[data-town-controls]")) return;
        const rect = e.currentTarget.getBoundingClientRect();
        zoomAt(2, e.clientX - rect.left, e.clientY - rect.top);
      }}
    >
      <div className="h-full w-full origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
        {children}
      </div>
      <div data-town-controls className="absolute top-2 right-2 flex items-center gap-0.5 rounded-md border bg-background/90 p-0.5 shadow-sm">
        <Button size="icon-sm" variant="ghost" title="Rotate left" onClick={() => rotate(-90)}>
          <RotateCcwIcon />
        </Button>
        <Button size="icon-sm" variant="ghost" title="Rotate right" onClick={() => rotate(90)}>
          <RotateCwIcon />
        </Button>
        <Button size="icon-sm" variant="ghost" title="Zoom out" onClick={() => zoomAt(1 / 1.4)}>
          <ZoomOutIcon />
        </Button>
        <span className="w-10 text-center text-xs text-muted-foreground tabular-nums">{Math.round(view.zoom * 100)}%</span>
        <Button size="icon-sm" variant="ghost" title="Zoom in" onClick={() => zoomAt(1.4)}>
          <ZoomInIcon />
        </Button>
        <Button size="icon-sm" variant="ghost" title="Fit (wheel zooms, drag pans)" onClick={() => setView(FIT)}>
          <Maximize2Icon />
        </Button>
      </div>
    </div>
  );
}

function storedRotation(): Rotation {
  const r = Number(localStorage.getItem(ROTATION_KEY));
  return r === 90 || r === 180 || r === 270 ? r : 0;
}

function elapsed(since: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
}

export function TownScene({ data, onOpen, selected }: { data: BoardData; onOpen: (label: string) => void; selected?: string }) {
  const navigate = useNavigate();
  const now = useNow();
  const [rotation, setRotation] = useState<Rotation>(storedRotation);
  const rotate = (r: Rotation) => {
    localStorage.setItem(ROTATION_KEY, String(r));
    setRotation(r);
  };
  const active = useMemo(() => data.columns.filter((c) => c.active).map((c) => ({ id: c.id, label: c.label })), [data.columns]);
  const crew = data.crew;
  const shapeKey = JSON.stringify([active, crew.map((c) => c.label)]);
  // Rebuilt only when the rooms or the crew change; card and session changes only move people.
  const town = useMemo(() => buildTown(registry, active, crew.map((c) => c.label), (label) => crew.find((c) => c.label === label)?.role ?? label), [shapeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const live = useMemo(() => new Map(data.who.sessions.map((s) => [s.label, s])), [data.who]);
  const liveFocus = useMemo(() => new Set(crew.filter((c) => c.focus && live.has(c.label)).map((c) => c.focus!)), [crew, live]);
  const [desks, setDesks] = useState<DeskMap>(new Map());
  useEffect(() => setDesks((prev) => assignDesks(prev, active, data.cards, liveFocus)), [active, data.cards, liveFocus]);
  const chairOfCard = useMemo(() => {
    const m = new Map<string, string>();
    for (const [room, seats] of desks) seats.forEach((id, i) => id && m.set(id, town.deskChairs.get(room)![i]!));
    return m;
  }, [desks, town]);

  // The office is wide (rooms per column): people walk briskly.
  const behavior = useBehaviorPlayback(town.scene, registry, { control: crew.map((c) => personId(c.label)), walkSpeed: 3.5 });
  useActorCommands(
    behavior,
    Object.fromEntries(crew.map((slot) => [personId(slot.label), commandFor(slot, slotInfo(data, slot), (id) => chairOfCard.get(id), town)])),
  );

  const cardById = useMemo(() => new Map(data.cards.map((c) => [c.id, c])), [data.cards]);
  const liveRoles = new Set(data.who.sessions.map((s) => s.role));
  const tone = (slot: CrewSlot): Tone => {
    const s = live.get(slot.label);
    if (!s) return "off";
    if (s.busy) return "working";
    return slotInfo(data, slot).pending > 0 ? "inbox" : "idle";
  };
  /** A message's recipient as a crew label: who took it, the instance it names, else the role's first live instance or #1. */
  const recipient = (to: string, takenBy?: string): string | undefined => {
    if (takenBy) return takenBy;
    if (crew.some((c) => c.label === to)) return to;
    const slots = crew.filter((c) => c.role === to);
    return (slots.find((c) => live.has(c.label)) ?? slots[0])?.label;
  };

  const overlay = ({ project, top, bounds, hulls }: SceneOverlay) => {
    const t = Date.now();
    return (
      <g pointerEvents="none" fontFamily="var(--font-sans, sans-serif)" stroke="var(--background)" strokeWidth={3} strokeLinejoin="round" paintOrder="stroke">
        {town.rooms.map((r) => {
          const [x, y] = project([r.x0 + 0.3, r.y0 + 0.3, 0]);
          const inRoom = data.cards.filter((c) => c.column === r.id);
          const waiting = inRoom.filter((c) => c.next).length;
          const seated = desks.get(r.id)?.filter(Boolean).length ?? 0;
          const wanted = inRoom.filter((c) => c.next || liveFocus.has(c.id)).length;
          const extra = desks.has(r.id)
            ? `${inRoom.length} ${inRoom.length === 1 ? "card" : "cards"} · ${waiting} waiting${wanted > seated ? ` · +${wanted - DESKS_PER_ROOM} more` : ""}`
            : "";
          return (
            <text key={r.id} x={x} y={y} fontSize={15} fontWeight={600} className="fill-foreground">
              {r.label}
              {extra && <tspan className="fill-muted-foreground" fontWeight={400}>{` · ${extra}`}</tspan>}
            </text>
          );
        })}
        {[...desks].flatMap(([room, seats]) =>
          seats.map((id, i) => {
            if (!id) return null;
            const at = top(town.desks.get(room)![i]!);
            const card = cardById.get(id);
            if (!at || !card) return null;
            return (
              <text key={id} x={at[0]} y={at[1] - 18} fontSize={11} textAnchor="middle" className="fill-foreground">
                <tspan fontFamily="var(--font-mono, monospace)">{id}</tspan>
                {card.next && <tspan className={liveRoles.has(card.next) ? "fill-muted-foreground" : "fill-warn"}>{` → ${card.next}`}</tspan>}
              </text>
            );
          }),
        )}
        {crew.map((slot) => {
          const box = bounds(personId(slot.label));
          if (!box) return null;
          const x = (box.minX + box.maxX) / 2;
          const s = live.get(slot.label);
          const k = tone(slot);
          const pending = slotInfo(data, slot).pending;
          const state = k === "off" ? "off" : k === "working" ? `working ${s?.busySince ? elapsed(s.busySince, t) : ""}` : k === "inbox" ? `${pending} inbox` : "idle";
          const mail = data.messages.some((m) => !m.takenBy && addressedTo(m, slot) && t - Date.parse(m.at) < FRESH_MS);
          return (
            <text key={slot.label} x={x} y={box.maxY + 11} fontSize={11} textAnchor="middle" className={TONE_FILL[k]}>
              <tspan fontWeight={600} fontFamily="var(--font-mono, monospace)">
                {mail ? "✉ " : ""}
                {slot.label}
              </tspan>
              <tspan x={x} dy={12} fontSize={9}>
                {state.trim()}
                {slot.focus && k !== "off" ? ` · ${slot.focus}` : ""}
              </tspan>
            </text>
          );
        })}
        {selected && <HullOutline hull={hulls.get(personId(selected))} color="var(--primary)" width={2} fillOpacity={0.08} />}
        {data.messages.map((m) => {
          const age = t - Date.parse(m.at);
          if (age < 0 || age > ENVELOPE_MS) return null;
          const to = recipient(m.to, m.takenBy);
          const end = to && top(personId(to));
          if (!end) return null;
          const start: Vec2 = (crew.some((c) => c.label === m.from) && top(personId(m.from))) || project(town.mailbox);
          const p = Math.min(1, age / FLY_MS);
          const x = start[0] + (end[0] - start[0]) * p;
          const y = start[1] + (end[1] - start[1]) * p - Math.sin(p * Math.PI) * 30 - 8;
          return (
            <text key={m.id} x={x} y={y} fontSize={20} textAnchor="middle" className="fill-primary" opacity={p < 1 ? 1 : 1 - (age - FLY_MS) / (ENVELOPE_MS - FLY_MS)}>
              ✉
            </text>
          );
        })}
      </g>
    );
  };

  return (
    <PanZoom rotation={rotation} onRotate={rotate}>
      <IsoScene
        scene={town.scene}
        registry={registry}
        rotation={rotation}
        behavior={behavior}
        showActivities
        showGrid={false}
        className="h-full w-full"
        onActivityClick={(id) => {
          const label = labelOfPerson(id);
          if (label) onOpen(label);
        }}
        onSceneClick={(_point, object) => {
          if (!object) return;
          const label = labelOfPerson(object.id);
          if (label) return onOpen(label);
          const desk = town.deskOf.get(object.id);
          const card = desk && desks.get(desk.room)?.[desk.index];
          if (card) void navigate({ to: "/cards/$cardId", params: { cardId: card } });
        }}
        renderOverlay={overlay}
      />
    </PanZoom>
  );
}
