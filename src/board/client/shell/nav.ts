// Top navigation: one page per view, grouped (work · team · operations · configuration), with per-page counts.
import {
  Building2Icon,
  ClockIcon,
  FileTextIcon,
  FlaskConicalIcon,
  KanbanIcon,
  ListTodoIcon,
  ScrollTextIcon,
  ServerIcon,
  UsersIcon,
  WorkflowIcon,
} from "lucide-react";
import type { BoardData } from "../api.ts";

export type NavPath = "/cards" | "/board" | "/workflow" | "/team" | "/town" | "/envs" | "/schedules" | "/prompts" | "/contracts" | "/reports";

export interface NavItem {
  to: NavPath;
  label: string;
  icon: typeof UsersIcon;
  /** Count shown beside the label; `tone` colours it. */
  count?: number;
  tone?: "warn" | "fail";
}

export function navGroups(data: BoardData): NavItem[][] {
  const pings = data.cards.filter((c) => c.ownerPing).length;
  const failed = data.environments.reduce((n, e) => n + e.services.filter((s) => s.phase === "failed").length, 0);
  const running = data.schedules.filter((s) => s.current).length;
  return [
    [
      { to: "/cards", label: "Cards", icon: ListTodoIcon, count: pings, tone: "warn" },
      { to: "/board", label: "Board", icon: KanbanIcon },
      { to: "/workflow", label: "Workflow", icon: WorkflowIcon },
    ],
    [
      { to: "/team", label: "Team", icon: UsersIcon, count: data.who.sessions.length },
      { to: "/town", label: "Town", icon: Building2Icon },
    ],
    [
      { to: "/envs", label: "Environments", icon: ServerIcon, count: failed, tone: "fail" },
      { to: "/schedules", label: "Schedules", icon: ClockIcon, count: running },
    ],
    [
      { to: "/prompts", label: "Prompts", icon: FileTextIcon },
      { to: "/contracts", label: "Contracts", icon: ScrollTextIcon },
      ...(data.reports.length ? [{ to: "/reports", label: "Reports", icon: FlaskConicalIcon } as const] : []),
    ],
  ];
}

export const navItems = (data: BoardData): NavItem[] => navGroups(data).flat();
