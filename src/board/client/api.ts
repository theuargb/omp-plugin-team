// Board client: the hub's loopback API (same origin), the query cache and the payload types (type-only imports from
// the hub, erased from the bundle).
import { QueryClient, useQuery } from "@tanstack/react-query";
import type { BoardData } from "../../hub/hub.ts";

export type { ActivityItem } from "../../shared/activity.ts";
export type { CardEvent } from "../../hub/events.ts";
export type { BoardCard, BoardData, CrewSlot } from "../../hub/hub.ts";
export type { Notice } from "../../hub/notify.ts";
export type { EnvActionResponse, EnvView } from "../../env/types.ts";
export type { LockState } from "../../locks/locks.ts";
export type { PromptFile } from "../../hub/prompts.ts";
export type { ModelRoleOption, UsageAccount, UsageView } from "../../hub/omp.ts";
export type { ReportFile, RunCard } from "../../hub/reports.ts";
export type { RunRecord, ScheduleView } from "../../schedule/scheduler.ts";
export type { AskDecision, AskInput, BoardAsk, SendResponse, WhoEntry } from "../../shared/protocol.ts";
export { EFFORTS } from "../../shared/protocol.ts";

export const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, retry: false } } });

export async function api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const out = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new Error((typeof out === "object" && out?.error) || res.statusText);
  return out as T;
}

export const boardQuery = { queryKey: ["board"], queryFn: () => api<BoardData>("GET", "board") } as const;

/** The board payload; only rendered under AppShell, which shows the views once it has loaded. */
export function useBoard(): BoardData {
  return useQuery(boardQuery).data!;
}
