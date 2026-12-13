// List + detail split (detail only when selected); the split persists per view in localStorage.
import { useDefaultLayout } from "react-resizable-panels";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";

export function MasterDetail({ id, list, detail }: { id: string; list: React.ReactNode; detail?: React.ReactNode | null }) {
  const layout = useDefaultLayout({ id: `omp-team.layout.${id}`, panelIds: detail ? ["list", "detail"] : ["list"], storage: localStorage });
  return (
    <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1" defaultLayout={layout.defaultLayout} onLayoutChanged={layout.onLayoutChanged}>
      <ResizablePanel id="list" defaultSize="55" minSize="25" className="flex min-h-0 min-w-0 flex-col overflow-auto">
        {list}
      </ResizablePanel>
      {detail && (
        <>
          <ResizableHandle />
          <ResizablePanel id="detail" defaultSize="45" minSize="30" className="flex min-h-0 min-w-0 flex-col overflow-auto border-l">
            {detail}
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}
