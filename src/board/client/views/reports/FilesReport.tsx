// A `files` report: the folder's files newest first beside a viewer (markdown rendered, JSON pretty-printed, logs
// and other text as-is, images inline).
import { useQuery } from "@tanstack/react-query";
import { FileIcon, FileTextIcon, ImageIcon } from "lucide-react";
import { useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { projectApi, type ReportFile } from "@/api";
import { useProject } from "@/project";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import { EmptyState } from "@/shell/EmptyState";
import { Time } from "@/shell/Time";
import { cn } from "@/lib/utils";

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const fileUrl = (report: string, path: string) => `/api/reports/${encodeURIComponent(report)}/file?path=${encodeURIComponent(path)}`;

function size(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

function Viewer({ report, file }: { report: string; file: ReportFile }) {
  const project = useProject();
  const image = IMAGE.test(file.path);
  const text = useQuery({
    // The mtime re-reads a file that changed (a log being written).
    queryKey: ["report-file", project, report, file.path, file.mtime],
    queryFn: () => projectApi<string>(project, "GET", `reports/${encodeURIComponent(report)}/file?path=${encodeURIComponent(file.path)}`),
    enabled: !image,
  });
  if (image) return <img src={`${fileUrl(report, file.path)}&t=${file.mtime}`} alt={file.path} className="max-w-full self-start rounded border" />;
  if (text.error) return <p className="text-sm text-fail">{text.error.message}</p>;
  if (text.data === undefined) return null;
  if (/\.md$/i.test(file.path))
    return (
      <div className="markdown">
        <Markdown remarkPlugins={[remarkGfm]}>{text.data}</Markdown>
      </div>
    );
  let shown = text.data;
  if (/\.json$/i.test(file.path)) {
    try {
      shown = JSON.stringify(JSON.parse(text.data), null, 2);
    } catch {
      // not valid JSON (cut, or JSONL): show it as it is
    }
  }
  return (
    <CodeBlock size="sm">
      <CodeBlockContent wrap>{shown}</CodeBlockContent>
    </CodeBlock>
  );
}

export function FilesReport({ report }: { report: string }) {
  const project = useProject();
  const files = useQuery({
    queryKey: ["report-files", project, report],
    queryFn: async () => (await projectApi<{ files: ReportFile[] }>(project, "GET", `reports/${encodeURIComponent(report)}`)).files,
    // Roles write report files without telling the hub: look again now and then.
    refetchInterval: 15_000,
  });
  const [picked, setPicked] = useState<string | null>(null);
  const list = files.data ?? [];
  const open = list.find((f) => f.path === picked) ?? list[0];

  if (files.error) return <p className="p-3 text-sm text-fail">{files.error.message}</p>;
  if (files.data && !list.length) return <EmptyState title="no files yet" />;
  return (
    <div className="flex min-h-0 flex-1">
      <ul className="w-72 shrink-0 divide-y overflow-auto border-r">
        {list.map((f) => {
          const Icon = IMAGE.test(f.path) ? ImageIcon : /\.(md|txt|log|json)$/i.test(f.path) ? FileTextIcon : FileIcon;
          return (
            <li key={f.path}>
              <button
                type="button"
                title={f.path}
                onClick={() => setPicked(f.path)}
                className={cn("flex w-full flex-col gap-0.5 px-3 py-1.5 text-left hover:bg-muted/50", f.path === open?.path && "bg-accent")}
              >
                <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs">
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{f.path}</span>
                </span>
                <span className="flex gap-2 pl-5 text-[11px] text-muted-foreground">
                  <Time at={new Date(f.mtime).toISOString()} />
                  <span>{size(f.size)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto p-3">{open && <Viewer key={open.path} report={report} file={open} />}</div>
    </div>
  );
}
