// Relative timestamps ("3 min. ago") with the exact local time on hover; one shared 30 s ticker re-renders them.
import { useSyncExternalStore } from "react";
import { ago, localWhen } from "../format.ts";

let now = Date.now();
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(cb: () => void) {
  subs.add(cb);
  timer ??= setInterval(() => {
    now = Date.now();
    for (const s of subs) s();
  }, 30_000);
  return () => {
    subs.delete(cb);
    if (!subs.size) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now);
}

export function Time({ at, className }: { at: string; className?: string }) {
  useNow(); // re-render on the shared tick; the text uses the current time
  return (
    <time dateTime={at} title={localWhen(at)} className={`tabular-nums whitespace-nowrap ${className ?? ""}`}>
      {ago(at, Date.now())}
    </time>
  );
}

/** Compact duration since `since` ("45s", "12m", "3h"), title = exact time. */
export function Elapsed({ since, className }: { since: string; className?: string }) {
  const now = useNow();
  const s = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  const text = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
  return (
    <time dateTime={since} title={localWhen(since)} className={`tabular-nums ${className ?? ""}`}>
      {text}
    </time>
  );
}
