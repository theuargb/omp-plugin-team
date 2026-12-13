// AI Elements "Chat"/"Message" and "Prompt Input" patterns (render half only, no AI SDK): a thread of bubbles (the
// owner's on the right) and a composer on InputGroup.
import { SendIcon } from "lucide-react";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Message, MessageContent, MessageGroup, MessageHeader } from "@/components/ui/message";

export interface ChatEntry {
  id: string;
  /** Right side (the owner). */
  mine: boolean;
  author: React.ReactNode;
  /** Chips after the author (recipients). */
  tags?: React.ReactNode;
  meta?: React.ReactNode;
  text: string;
}

export function ChatThread({ entries, empty }: { entries: ChatEntry[]; empty?: React.ReactNode }) {
  if (!entries.length) return <>{empty}</>;
  return (
    <MessageGroup className="gap-3">
      {entries.map((e) => (
        <Message key={e.id} align={e.mine ? "end" : "start"}>
          <MessageContent className="min-w-0">
            <MessageHeader className={`flex flex-wrap items-center gap-1.5 text-xs ${e.mine ? "justify-end" : ""}`}>
              <span className="font-mono font-medium text-foreground">{e.author}</span>
              {e.tags}
              {e.meta && <span className="text-muted-foreground">{e.meta}</span>}
            </MessageHeader>
            <Bubble align={e.mine ? "end" : "start"} variant={e.mine ? "tinted" : "muted"}>
              <BubbleContent className="whitespace-pre-wrap break-words">{e.text}</BubbleContent>
            </Bubble>
          </MessageContent>
        </Message>
      ))}
    </MessageGroup>
  );
}

/** Textarea + footer (recipients, send). Ctrl/Cmd+Enter submits. */
export function PromptInput({
  value,
  onChange,
  onSubmit,
  placeholder,
  disabled,
  sending,
  footer,
  submitLabel = "Send",
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  placeholder?: string;
  disabled?: boolean;
  sending?: boolean;
  footer?: React.ReactNode;
  submitLabel?: string;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!disabled) onSubmit();
      }}
    >
      <InputGroup>
        <InputGroupTextarea
          value={value}
          placeholder={placeholder}
          rows={3}
          className="min-h-16 text-sm"
          onChange={(e) => onChange(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (!disabled) onSubmit();
            }
          }}
        />
        <InputGroupAddon align="block-end" className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{footer}</div>
          <InputGroupButton type="submit" size="sm" variant="default" disabled={disabled || sending}>
            <SendIcon />
            {submitLabel}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
