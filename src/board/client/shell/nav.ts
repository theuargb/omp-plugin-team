// Top navigation: one page per view, grouped (work · team · operations), with per-page counts.
import {
  Building2Icon,
  ClockIcon,
  FolderCodeIcon,
  FlaskConicalIcon,
  KanbanIcon,
  ListTodoIcon,
  ServerIcon,
  UsersIcon,
  WaypointsIcon,
} from "lucide-react";
import type { BoardData } from "../api.ts";
import { waitsOnOwner } from "../views/cards/helpers.ts";

export type NavPath = "/cards" | "/board" | "/workflow" | "/sources" | "/team" | "/town" | "/envs" | "/schedules" | "/reports";

export interface NavItem {
  to: NavPath;
  label: string;
  icon: typeof UsersIcon;
  /** Count shown beside the label; `tone` colours it. */
  count?: number;
  tone?: "warn" | "fail";
  /** Per-project page, unavailable in All projects. */
  disabled?: boolean;
}

export const PROJECT_ONLY: NavPath[] = ["/board", "/workflow", "/sources", "/envs", "/schedules", "/reports"];

export function navGroups(boards: BoardData[], all: boolean): NavItem[][] {
  const sum = (f: (d: BoardData) => number) => boards.reduce((n, d) => n + f(d), 0);
  const pings = sum((d) => d.cards.filter(waitsOnOwner).length);
  const failed = sum((d) => d.environments.reduce((n, e) => n + e.services.filter((s) => s.phase === "failed").length, 0));
  const running = sum((d) => d.schedules.filter((s) => s.current).length);
  const sessions = sum((d) => d.who.sessions.length);
  const reports = boards.some((d) => d.reports.length > 0);
  const groups: NavItem[][] = [
    [
      { to: "/cards", label: "Cards", icon: ListTodoIcon, count: pings, tone: "warn" },
      { to: "/board", label: "Board", icon: KanbanIcon },
      { to: "/workflow", label: "Workflow", icon: WaypointsIcon },
      { to: "/sources", label: "Sources", icon: FolderCodeIcon },
    ],
    [
      { to: "/team", label: "Team", icon: UsersIcon, count: sessions },
      { to: "/town", label: "Town", icon: Building2Icon },
    ],
    [
      { to: "/envs", label: "Environments", icon: ServerIcon, count: failed, tone: "fail" },
      { to: "/schedules", label: "Schedules", icon: ClockIcon, count: running },
      ...(reports ? [{ to: "/reports", label: "Reports", icon: FlaskConicalIcon } as const] : []),
    ],
  ];
  return groups.map((g) => g.map((item) => ({ ...item, disabled: all && PROJECT_ONLY.includes(item.to) })));
}

export const navItems = (boards: BoardData[], all: boolean): NavItem[] => navGroups(boards, all).flat().filter((i) => !i.disabled);
