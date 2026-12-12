// Board client: the hub's change feed (SSE). Every "change" refetches the open queries; React keeps what is being
// typed, so refreshes never wait for dialogs or focused fields.
import { useEffect, useState } from "react";
import { queryClient } from "./api.ts";

export function useLiveFeed(): boolean {
  const [live, setLive] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const feed = new EventSource("/api/events");
    feed.addEventListener("change", () => {
      clearTimeout(timer);
      timer = setTimeout(() => void queryClient.invalidateQueries(), 250);
    });
    feed.onopen = () => setLive(true);
    feed.onerror = () => setLive(false);
    return () => {
      clearTimeout(timer);
      feed.close();
    };
  }, []);
  return live;
}
