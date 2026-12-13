// AI Elements "Terminal" pattern (render half only): a Trace header line and the output in a CodeBlock. Follows the
// bottom on new text unless the reader scrolled up.
import { TerminalIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { CodeBlock, CodeBlockContent, CodeBlockCopyButton } from "@/components/ui/code-block";
import { Trace, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";

export function LogTerminal({
  title,
  file,
  text,
  live,
  actions,
}: {
  title: string;
  file?: string;
  text: string;
  live?: boolean;
  actions?: React.ReactNode;
}) {
  const pre = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const el = pre.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-2">
      <Trace className="flex-row items-center gap-2">
        <TraceLine status={live ? "running" : undefined} className="flex-1">
          <TraceIcon>
            <TerminalIcon />
          </TraceIcon>
          <TraceTitle className="text-foreground">{title}</TraceTitle>
          {file && <TraceDescription className="truncate font-mono">{file}</TraceDescription>}
        </TraceLine>
        {actions}
        <CodeBlockCopyButton value={text} />
      </Trace>
      <CodeBlock size="sm" className="min-h-0 flex-1">
        <CodeBlockContent
          ref={pre}
          wrap
          className="h-full"
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 40;
          }}
        >
          {text || "(empty)"}
        </CodeBlockContent>
      </CodeBlock>
    </div>
  );
}
