// The team chat's data: the newest page, older pages on demand, and what is new since then. All loaded items live in
// one query; its refetches (hub changes, owner actions, the timer) only ask for the newest items and merge them.
import { useQuery } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { type ChatItem, type ChatPage, projectApi, queryClient } from "@/api.ts";

const PAGE = 40;
/** Refetches overlap by this much: session files are written with a delay. */
const OVERLAP_MS = 60_000;
/** Agents write their sessions without telling the hub. */
const BUSY_POLL_MS = 5_000;

export const chatKey = (i: ChatItem): string => `${i.kind}:${i.kind === "terminal" ? i.to : i.from}:${i.id}`;

/** `next`'s items replace the ones they update; oldest first. */
function merge(prev: ChatItem[], next: ChatItem[]): ChatItem[] {
  const byKey = new Map(prev.map((i) => [chatKey(i), i]));
  for (const i of next) byKey.set(chatKey(i), i);
  return [...byKey.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function useChat(project: string, busy: boolean) {
  const [older, setOlder] = useState<{ loading: boolean; error?: string }>({ loading: false });
  const loading = useRef(false);
  const queryKey = ["chat", project];
  const query = useQuery({
    queryKey,
    queryFn: async (): Promise<ChatPage> => {
      const known = queryClient.getQueryData<ChatPage>(["chat", project]);
      if (!known) return projectApi<ChatPage>(project, "GET", `chat?limit=${PAGE}`);
      const newest = known.items.at(-1);
      const page = await projectApi<ChatPage>(project, "GET", `chat?since=${newest ? Date.parse(newest.at) - OVERLAP_MS : 0}`);
      // An older page may have arrived meanwhile.
      const now = queryClient.getQueryData<ChatPage>(["chat", project]) ?? known;
      return { items: merge(now.items, page.items), before: now.before, failed: page.failed };
    },
    refetchInterval: busy ? BUSY_POLL_MS : false,
  });
  const before = query.data?.before;
  const loadOlder = useCallback(async () => {
    if (before === undefined || loading.current) return;
    loading.current = true;
    setOlder({ loading: true });
    try {
      const page = await projectApi<ChatPage>(project, "GET", `chat?limit=${PAGE}&before=${before}`);
      queryClient.setQueryData<ChatPage>(["chat", project], (now) => now && { ...now, items: merge(page.items, now.items), before: page.before });
      setOlder({ loading: false });
    } catch (error) {
      setOlder({ loading: false, error: (error as Error).message });
    }
    loading.current = false;
  }, [project, before]);
  return { page: query.data, error: query.error, retry: query.refetch, older, loadOlder };
}
