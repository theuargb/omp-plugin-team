import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { ChevronRight, FileCode2, FileSymlink, Folder, FolderOpen, LockKeyhole, RefreshCw, WrapText } from "lucide-react";
import { useEffect, useState } from "react";
import { useDefaultLayout } from "react-resizable-panels";
import type { SourceEntry, SourcePage } from "../../../../hub/sources.ts";
import { projectApi, queryClient } from "@/api.ts";
import { Button } from "@/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { useHighlightedCode } from "@/hooks/use-highlighted-code.ts";
import { cn } from "@/lib/utils";
import { useProject } from "@/project.ts";

// Files change independently of the hub's event feed. Refresh explicitly; don't retain closed files.
const sourceOptions = { staleTime: "static", gcTime: 0 } as const;
const row = "flex h-7 w-full items-center gap-1.5 pr-2 text-left hover:bg-accent/70";

function Directory({ path, selected, depth = 0 }: { path: string; selected?: string; depth?: number }) {
  const project = useProject();
  const { data, error } = useQuery({
    ...sourceOptions,
    queryKey: ["sources", project, "dir", path],
    queryFn: () => projectApi<SourceEntry[]>(project, "GET", `sources?path=${encodeURIComponent(path)}`),
  });
  const paddingLeft = 8 + depth * 15;
  if (error || !data?.length) return (
    <div style={{ paddingLeft: paddingLeft + 20 }} className={cn("py-1 text-xs text-muted-foreground", error && "text-destructive")}>
      {error?.message ?? (data ? "Empty folder" : "Loading…")}
    </div>
  );
  return data.map(({ name, kind }) => {
    const child = path ? `${path}/${name}` : name;
    if (kind === "folder") return <Branch key={child} path={child} name={name} selected={selected} depth={depth} />;
    const style = { paddingLeft: paddingLeft + 20 };
    if (kind !== "file") return (
      <div key={child} style={style} className={cn(row, "text-muted-foreground")} title={kind === "link" ? "Symbolic link" : "Special file"}>
        <FileSymlink className="size-4 shrink-0" /> <span className="truncate">{name}</span>
      </div>
    );
    return (
      <Link key={child} to="/sources" search={{ file: child }} style={style} title={child}
        className={cn(row, selected === child && "bg-blue-500/15 font-medium hover:bg-blue-500/20")}>
        <FileCode2 className="size-4 shrink-0 text-blue-500" /> <span className="truncate">{name}</span>
      </Link>
    );
  });
}

function Branch({ path, name, selected, depth }: { path: string; name: string; selected?: string; depth: number }) {
  const contains = selected?.startsWith(`${path}/`) ?? false;
  const [open, setOpen] = useState(contains);
  useEffect(() => { if (contains) setOpen(true); }, [contains, selected]);
  const Icon = open ? FolderOpen : Folder;
  return (
    <>
      <button className={row} style={{ paddingLeft: 8 + depth * 15 }} title={path} aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")} />
        <Icon className="size-4 shrink-0 text-amber-500" /> <span className="truncate">{name}</span>
      </button>
      {open && <Directory path={path} selected={selected} depth={depth + 1} />}
    </>
  );
}

function Code({ text, file, wrap }: { text: string; file: string; wrap: boolean }) {
  const extension = file.split(".").pop()!.toLowerCase();
  const language = extension === "jsonc" ? "json" : extension;
  const lines = useHighlightedCode(text, text.length < 64_000 ? language : "");
  return (
    <pre className={cn("py-3 font-mono text-[13px] leading-5 [tab-size:4]", wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "w-max min-w-full")}>
      {lines.map((line, i) => (
        <span key={i} className="flex min-h-5 pr-4 hover:bg-muted/50">
          <span aria-hidden className="sticky left-0 mr-4 w-16 shrink-0 select-none border-r bg-background pr-3 text-right text-muted-foreground">{i + 1}</span>
          <span className="min-w-0">{line}</span>
        </span>
      ))}
    </pre>
  );
}

function Viewer({ file }: { file: string }) {
  const project = useProject();
  const [wrap, setWrap] = useState(false);
  const query = useInfiniteQuery({
    ...sourceOptions,
    queryKey: ["sources", project, "file", file],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => projectApi<SourcePage>(project, "GET", `sources?file&path=${encodeURIComponent(file)}&offset=${pageParam}`),
    getNextPageParam: (page) => page.next,
  });
  const pages = query.data?.pages;
  const binary = pages?.some((page) => page.text === null);
  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs text-muted-foreground">
        <FileCode2 className="size-4 shrink-0 text-blue-500" />
        <span className="flex-1 truncate font-mono text-foreground" title={file}>{file}</span>
        {pages && <span>{pages[0]!.size.toLocaleString()} bytes</span>}
        <LockKeyhole className="size-3.5" /> Read only
        <Button size="icon-sm" variant="ghost" aria-label="Wrap lines" title="Wrap lines" aria-pressed={wrap} onClick={() => setWrap(!wrap)}><WrapText /></Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto text-sm">
        {query.error ? <p className="p-4 text-destructive">{query.error.message}</p> : !pages ? <p className="p-4">Loading…</p> : binary ? (
          <p className="p-4 text-muted-foreground">Binary file · no text preview</p>
        ) : !pages[0]!.size ? <p className="p-4 text-muted-foreground">Empty file</p> : (
          <Code file={file} text={pages.map((page) => page.text).join("")} wrap={wrap} />
        )}
        {query.hasNextPage && <Button className="m-3" variant="outline" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>Load more</Button>}
      </div>
    </>
  );
}

export function SourcesView() {
  const project = useProject();
  const { file } = useSearch({ from: "/sources" });
  const layout = useDefaultLayout({ id: "omp-team.layout.sources", panelIds: ["tree", "viewer"], storage: localStorage });
  return (
    <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1" defaultLayout={layout.defaultLayout} onLayoutChanged={layout.onLayoutChanged}>
      <ResizablePanel id="tree" defaultSize="22%" minSize="140px" className="flex min-h-0 flex-col bg-muted/25">
        <div className="flex h-10 shrink-0 items-center justify-between border-b px-3 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          Explorer
          <Button aria-label="Refresh sources" title="Refresh sources" size="icon-sm" variant="ghost" onClick={() => void queryClient.resetQueries({ queryKey: ["sources", project] })}><RefreshCw /></Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto py-1 text-[13px]"><Directory key={project} path="" selected={file} /></div>
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel id="viewer" minSize="30%" className="flex min-h-0 flex-col border-l">
        {file ? <Viewer key={`${project}/${file}`} file={file} /> : (
          <div className="m-auto flex flex-col items-center gap-3 text-sm text-muted-foreground">
            <FileCode2 className="size-10 stroke-1" /> Select a file to view its source
          </div>
        )}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
