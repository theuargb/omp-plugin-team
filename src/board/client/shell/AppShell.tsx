// Root layout: top navigation, config/tracker problems, the current page, the activity rail and the ⌘K palette.
import { useQuery } from "@tanstack/react-query";
import { Outlet } from "@tanstack/react-router";
import { useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { boardQuery } from "../api.ts";
import { useSearchHotkey } from "../hotkeys.ts";
import { ActivityRail } from "./ActivityRail.tsx";
import { CommandPalette } from "./CommandPalette.tsx";
import { TopNav } from "./TopNav.tsx";

const RAIL_KEY = "omp-team.activity";

function Problems({ items }: { items: (string | undefined)[] }) {
  return items
    .filter(Boolean)
    .map((text) => (
      <Alert key={text} variant="destructive" className="mx-3 mt-2 w-auto py-2">
        <AlertDescription className="whitespace-pre-wrap break-words">{text}</AlertDescription>
      </Alert>
    ));
}

export function AppShell() {
  const board = useQuery(boardQuery);
  const [palette, setPalette] = useState(false);
  const [rail, setRail] = useState(() => {
    const v = localStorage.getItem(RAIL_KEY);
    return v === null ? window.innerWidth >= 1600 : v === "1";
  });
  const toggleRail = () =>
    setRail((v) => {
      localStorage.setItem(RAIL_KEY, v ? "0" : "1");
      return !v;
    });
  useHotkeys("mod+k", (e) => (e.preventDefault(), setPalette((v) => !v)), { enableOnFormTags: true });
  useSearchHotkey();

  const data = board.data;
  if (!data) {
    return (
      <div className="flex h-screen flex-col gap-2 p-3">
        {board.error ? <Problems items={[board.error.message]} /> : <Skeleton className="h-8 w-full" />}
        {!board.error && <Skeleton className="h-full w-full" />}
      </div>
    );
  }
  return (
    <div className="flex h-screen min-h-0 flex-col overflow-hidden">
      <TopNav onSearch={() => setPalette(true)} onToggleActivity={toggleRail} activity={rail} />
      <Problems items={[board.error?.message, data.configError && `config: ${data.configError}`, data.trackerError && `tracker: ${data.trackerError}`]} />
      <div className="flex min-h-0 flex-1">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Outlet />
        </main>
        {rail && <ActivityRail />}
      </div>
      <CommandPalette open={palette} onOpenChange={setPalette} />
    </div>
  );
}
