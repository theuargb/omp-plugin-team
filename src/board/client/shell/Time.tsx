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
