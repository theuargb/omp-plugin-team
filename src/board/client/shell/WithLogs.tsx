// A view with a bottom logs panel (k9s-style): content above, a resizable terminal below while `open`.
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { useDefaultLayout } from "react-resizable-panels";
import { LogTerminal } from "@/components/ai/terminal";
import { Button } from "@/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";

export interface LogSource {
  file?: string;
  text: string;
}

export function WithLogs({
  open,
  title,
  sourceKey,
  source,
  poll = true,
  actions,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  /** Query key of the source (changes refetch). */
  sourceKey: unknown[];
  source: () => Promise<LogSource>;
  /** Refetch every 2 s while open. */
  poll?: boolean;
  actions?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const layout = useDefaultLayout({ id: "omp-team.layout.logs", panelIds: open ? ["content", "logs"] : ["content"], storage: localStorage });
  const logs = useQuery({ queryKey: ["logs", ...sourceKey], queryFn: source, enabled: open, refetchInterval: open && poll ? 2000 : false });
  return (
    <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1" defaultLayout={layout.defaultLayout} onLayoutChanged={layout.onLayoutChanged}>
      <ResizablePanel id="content" minSize="20" className="flex min-h-0 flex-col">
        {children}
      </ResizablePanel>
      {open && (
        <>
          <ResizableHandle />
          <ResizablePanel id="logs" defaultSize="35" minSize="15" className="flex min-h-0 flex-col bg-muted/30">
            <LogTerminal
              title={title}
              file={logs.data?.file}
              text={logs.error ? `error: ${logs.error.message}` : (logs.data?.text ?? "")}
              live={poll}
              actions={
                <>
                  {actions}
                  <Button size="icon-xs" variant="ghost" aria-label="Close logs" onClick={onClose}>
                    <XIcon />
                  </Button>
                </>
              }
            />
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}
