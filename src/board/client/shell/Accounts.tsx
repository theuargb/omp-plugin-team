// Header account menu: every authenticated omp account (all providers) with its usage-limit windows (`omp usage`).
import { useQuery } from "@tanstack/react-query";
import { CircleUserIcon, RefreshCwIcon } from "lucide-react";
import { Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { api, queryClient, type UsageAccount, type UsageView } from "../api.ts";
import { fail } from "../notify.ts";
import { Time } from "./Time.tsx";

const usageQuery = { queryKey: ["usage"], queryFn: () => api<UsageView>("GET", "usage") } as const;

function Account({ account: a }: { account: UsageAccount }) {
  return (
    <div className="flex flex-col gap-1 rounded-md px-2 py-1.5">
      <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
        <span className="min-w-0 truncate">{a.account}</span>
        {a.plan && <span className="rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground">{a.plan}</span>}
      </div>
      {a.limits.map((l) => (
        <div key={l.label} className="flex items-center gap-2 text-xs">
          <span className="w-20 shrink-0 truncate text-muted-foreground">{l.label}</span>
          <div className="h-1.5 flex-1 rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full", l.usedFraction >= 1 ? "bg-fail" : l.usedFraction >= 0.8 ? "bg-warn" : "bg-primary")}
              style={{ width: `${Math.round(l.usedFraction * 100)}%` }}
            />
          </div>
          <span className="w-9 shrink-0 text-right tabular-nums">{Math.round(l.usedFraction * 100)}%</span>
          <span className="w-20 shrink-0 text-right text-muted-foreground">{l.resetsAt && <Time at={l.resetsAt} />}</span>
        </div>
      ))}
    </div>
  );
}

function Body({ view }: { view: UsageView }) {
  if (!view.accounts.length && !view.withoutUsage.length) return <div className="px-2 py-3 text-[13px] text-muted-foreground">No authenticated accounts (omp login).</div>;
  const providers = [...new Set(view.accounts.map((a) => a.provider))];
  return (
    <>
      {providers.map((p) => (
        <Fragment key={p}>
          <div className="flex items-center gap-1.5 px-2 pt-2 pb-0.5 text-xs font-medium">
            {p}
            {view.exhaustedProviders.includes(p) && <span className="rounded bg-fail/15 px-1.5 text-[11px] leading-5 text-fail">a window used up on every account</span>}
          </div>
          {view.accounts
            .filter((a) => a.provider === p)
            .map((a) => (
              <Account key={`${a.provider}|${a.account}`} account={a} />
            ))}
        </Fragment>
      ))}
      {view.withoutUsage.length > 0 && (
        <>
          <div className="px-2 pt-2 pb-0.5 text-xs font-medium">No usage data</div>
          {view.withoutUsage.map((a) => (
            <div key={`${a.provider}|${a.account}`} className="truncate px-2 py-1 text-[13px] text-muted-foreground">
              {a.provider} · {a.account}
            </div>
          ))}
        </>
      )}
    </>
  );
}

export function Accounts() {
  const usage = useQuery({ ...usageQuery, staleTime: 60_000, refetchInterval: 5 * 60_000 });
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      queryClient.setQueryData(usageQuery.queryKey, await api<UsageView>("GET", "usage?refresh=1"));
    } catch (error) {
      fail((error as Error).message);
    } finally {
      setRefreshing(false);
    }
  };
  const exhausted = (usage.data?.exhaustedProviders.length ?? 0) > 0;
  return (
    <Popover>
      <PopoverTrigger render={<Button size="icon-sm" variant="ghost" aria-label="Accounts and usage limits" title="Accounts and usage limits" className="relative" />}>
        <CircleUserIcon />
        {exhausted && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-fail" />}
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70vh] w-[26rem] gap-0 overflow-y-auto p-1">
        <div className="flex items-center gap-2 px-2 py-1">
          <span className="text-xs font-medium text-muted-foreground">Accounts</span>
          {usage.data && (
            <span className="text-xs text-muted-foreground">
              as of <Time at={usage.data.at} />
            </span>
          )}
          <div className="flex-1" />
          <Button size="icon-xs" variant="ghost" aria-label="Refresh usage" disabled={refreshing} onClick={() => void refresh()}>
            <RefreshCwIcon className={cn(refreshing && "animate-spin")} />
          </Button>
        </div>
        {usage.data ? (
          <Body view={usage.data} />
        ) : usage.error ? (
          <div className="px-2 py-3 text-[13px] text-fail">{usage.error.message}</div>
        ) : (
          <div className="flex items-center gap-2 px-2 py-3 text-[13px] text-muted-foreground">
            <Spinner /> Reading usage…
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
