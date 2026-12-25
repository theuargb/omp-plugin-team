// One environment copy as a card (status + name + owner, services as pills, source/url/hold, queue, actions, inline
// progress), plus the Start/Restart/⋯ actions shared with the detail pane header.
import { useMutationState } from "@tanstack/react-query";
import { ExternalLinkIcon, LockIcon } from "lucide-react";
import { useState } from "react";
import type { EnvActionBody } from "@/actions";
import type { EnvView } from "@/api";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ConfirmPopover } from "@/shell/ConfirmPopover";
import { RowActions } from "@/shell/RowActions";
import { StatusDot, phaseDot } from "@/shell/StatusDot";
import { Time } from "@/shell/Time";
import { aggregate, useEnvAction } from "./useEnvAction.ts";

const CHIP = "inline-flex items-center rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground";

/** Primary Start/Restart plus the ⋯ menu; shared by the copy card and the pane header. */
export function EnvActions({ env: e, onLogs }: { env: EnvView; onLogs: (log: string) => void }) {
  const run = useEnvAction(e.copy);
  const [stopOpen, setStopOpen] = useState(false);
  const go = (body: EnvActionBody) => run.mutate(body);
  const stopped = aggregate(e) === "stopped" || aggregate(e) === "failed";
  const firstService = e.services[0]?.name;
  return (
    <RowActions
      always
      primary={
        <>
          <ConfirmPopover title={`Stop ${e.copy}?`} action="Stop" open={stopOpen} onOpenChange={setStopOpen} onConfirm={() => go({ action: "stop" })}>
            <button type="button" tabIndex={-1} aria-hidden className="size-0 p-0" />
          </ConfirmPopover>
          <Button size="xs" variant="outline" onClick={() => go({ action: stopped ? "start" : "restart" })}>
            {stopped ? "Start" : "Restart"}
          </Button>
        </>
      }
      menu={
        <>
          <DropdownMenuItem onClick={() => go({ action: "start" })}>Start</DropdownMenuItem>
          <DropdownMenuItem onClick={() => go({ action: "restart" })}>Restart</DropdownMenuItem>
          <DropdownMenuItem onClick={() => setStopOpen(true)}>Stop</DropdownMenuItem>
          {e.tasks.length > 0 && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Run task</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {e.tasks.map((t) => (
                  <DropdownMenuItem key={t.name} onClick={() => go({ action: "run", task: t.name })}>
                    {t.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          {(e.hold || firstService) && <DropdownMenuSeparator />}
          {e.hold && <DropdownMenuItem onClick={() => go({ action: "release" })}>Release</DropdownMenuItem>}
          {firstService && <DropdownMenuItem onClick={() => onLogs(firstService)}>Logs</DropdownMenuItem>}
        </>
      }
    />
  );
}

/** Source (`label@commit` + dirty chip), URL and hold facts of a copy; shared by the card and the pane header. */
export function EnvFacts({ env: e, className }: { env: EnvView; className?: string }) {
  const httpUrl = e.url && /^https?:/.test(e.url);
  return (
    <>
      {e.source && (
        <div className={cn("flex items-center gap-1.5 text-xs", className)}>
          <span className="truncate font-mono text-muted-foreground">
            {e.source.label}@{e.source.commit}
          </span>
          {e.source.dirty && <span className="rounded bg-warn/15 px-1.5 text-[11px] leading-5 text-warn">+dirty</span>}
        </div>
      )}
      {e.url && (
        <div className={cn("flex min-w-0 items-center gap-1 text-xs", className)}>
          {httpUrl ? (
            <a
              href={e.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-w-0 items-center gap-1 text-primary hover:underline"
              onClick={(ev) => ev.stopPropagation()}
            >
              <span className="truncate">{e.url.replace(/^https?:\/\//, "")}</span>
              <ExternalLinkIcon className="size-3 shrink-0" />
            </a>
          ) : (
            <span className="truncate text-muted-foreground">{e.url}</span>
          )}
        </div>
      )}
      {e.hold && (
        <Tooltip>
          <TooltipTrigger render={<div className={cn("flex items-center gap-1.5 text-xs text-muted-foreground", className)} />}>
            <LockIcon className="size-3 shrink-0" />
            <span className="truncate">
              {e.hold.turn ? "turn of" : "held by"} {e.hold.holders.map((h) => h.label).join(", ")} until <Time at={e.hold.until} />
            </span>
          </TooltipTrigger>
          <TooltipContent>{e.hold.reason}</TooltipContent>
        </Tooltip>
      )}
    </>
  );
}

export function EnvCard({
  env: e,
  selected,
  highlighted,
  onOpen,
  onLogs,
}: {
  env: EnvView;
  selected: boolean;
  highlighted: boolean;
  onOpen: () => void;
  onLogs: (log: string) => void;
}) {
  const pending = useMutationState({
    filters: { mutationKey: ["env", e.copy], status: "pending" },
    select: (m) => m.state.variables as EnvActionBody | undefined,
  });
  const progress = pending.length + e.queue.length > 0;
  return (
    // biome-ignore lint/a11y/useSemanticElements: the card holds buttons and links, so it cannot itself be a button
    <div
      role="button"
      tabIndex={0}
      data-nav-key={e.copy}
      className={cn(
        "flex cursor-pointer flex-col gap-3 rounded-lg border bg-card p-3 text-[13px] outline-none transition-colors hover:border-foreground/25 focus-visible:ring-1 focus-visible:ring-ring",
        selected && "border-primary ring-2 ring-primary hover:border-primary",
        highlighted && !selected && "ring-1 ring-ring",
      )}
      onClick={onOpen}
      onKeyDown={(ev) => ev.target === ev.currentTarget && ev.key === " " && (ev.preventDefault(), onOpen())}
    >
      <div className="flex items-center gap-2">
        <StatusDot state={aggregate(e)} label={null} className="text-sm" />
        <span className="min-w-0 truncate font-mono font-medium">{e.copy}</span>
        {e.owner && <span className={cn(CHIP, "shrink-0")}>{e.owner}</span>}
        {e.queue.length > 0 && (
          <Tooltip>
            <TooltipTrigger render={<span className="ml-auto shrink-0 rounded bg-warn/15 px-1.5 text-[11px] leading-5 text-warn" />}>
              {e.queue.length} queued
            </TooltipTrigger>
            <TooltipContent className="whitespace-pre-line">
              {e.queue.map((q) => `${q.action}${q.target ? ` ${q.target}` : ""} from ${q.from} by ${q.by.join(", ")} (${q.state})`).join("\n")}
            </TooltipContent>
          </Tooltip>
        )}
      </div>

      {e.services.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {e.services.map((s) => (
            <Tooltip key={s.name}>
              <TooltipTrigger
                render={<span className={cn(CHIP, "gap-1.5", s.phase === "failed" && "bg-fail/15 text-fail")} />}
              >
                <StatusDot state={phaseDot(s.phase)} label={null} />
                {s.name}
              </TooltipTrigger>
              <TooltipContent>
                {s.name} {s.phase}
                {s.detail ? ` — ${s.detail}` : ""}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
      )}

      {(e.source || e.url || e.hold) && (
        <div className="flex min-w-0 flex-col gap-1">
          <EnvFacts env={e} />
        </div>
      )}

      <div className="flex flex-col gap-1.5 border-t pt-2">
        {progress && (
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            {pending.map((v, i) => (
              <ProgressRow key={`p${i}`}>
                {v?.action ?? "request"}
                {v?.task ? ` ${v.task}` : ""} · requesting…
              </ProgressRow>
            ))}
            {e.queue.map((q) => (
              <ProgressRow key={q.id}>
                {q.action}
                {q.target ? ` ${q.target}` : ""} · {q.state}
                {q.progress ? ` · ${q.progress}` : ""} · by {q.by.join(", ")}
              </ProgressRow>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            {e.services.length} service{e.services.length === 1 ? "" : "s"}
            {e.tasks.length > 0 && ` · ${e.tasks.length} task${e.tasks.length === 1 ? "" : "s"}`}
          </span>
          <EnvActions env={e} onLogs={onLogs} />
        </div>
      </div>
    </div>
  );
}

function ProgressRow({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-2">
      <Spinner className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}
