// Board client: the hub's loopback API (same origin), the query cache and the payload types (type-only imports from
// the hub, erased from the bundle).
import { QueryClient } from "@tanstack/react-query";

export type { CardEvent } from "../../hub/events.ts";
export type { BoardCard, BoardData } from "../../hub/hub.ts";
export type { EnvActionResponse, EnvView } from "../../env/types.ts";
export type { PromptFile } from "../../hub/prompts.ts";
export type { RunCard } from "../../hub/reports.ts";
export type { RunRecord, ScheduleView } from "../../schedule/scheduler.ts";
export type { SendResponse, WhoEntry } from "../../shared/protocol.ts";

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
