// The owner's message box in the team chat. `@` tags agents; without a tag the message goes to whoever it went to last,
// shown as "To" before sending. The draft and the last recipients are kept per project.
import { useNavigate, useSearch } from "@tanstack/react-router";
import { SendIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type BoardData, projectApi, type SendResponse } from "@/api.ts";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { cn } from "@/lib/utils";
import { act } from "@/notify.ts";
import { useProject } from "@/project.ts";
import { StatusDot } from "@/shell/StatusDot.tsx";
import { EVERYONE, parseMentions, tagAt } from "../../../../shared/mentions.ts";
import { useStored } from "../cards/helpers.ts";
import { type SlotState, chip, slotInfo, slotStatus } from "./RoleTile.tsx";

interface Option {
  tag: string;
  emoji: string;
  hint?: string;
  state?: SlotState;
}

function tagOptions(data: BoardData): Option[] {
  const live = data.who.sessions.length;
  return [
    ...data.roles.flatMap((r): Option[] => {
      const slots = data.crew.filter((c) => c.role === r.name);
      const rows = slots.map((s): Option => ({ tag: s.label, emoji: r.emoji, hint: s.focus && `on ${s.focus}`, state: slotStatus(slotInfo(data, s)) }));
      return r.maxInstances > 1 ? [{ tag: r.name, emoji: r.emoji, hint: `any one of ${r.maxInstances}` }, ...rows] : rows;
    }),
    { tag: EVERYONE, emoji: "📣", hint: live ? `${live} running session${live === 1 ? "" : "s"}` : "no running session" },
  ];
}

export function ChatComposer({ data }: { data: BoardData }) {
  const project = useProject();
  const navigate = useNavigate();
  const { to: preset } = useSearch({ from: "/team" });
  const [text, setText] = useStored(`omp-team.chat.draft.${project}`, "");
  const [last, setLast] = useStored<string[]>(`omp-team.chat.to.${project}`, []);
  const [caret, setCaret] = useState(0);
  const [marked, setMarked] = useState(0);
  /** Where the tag list was closed with Escape. */
  const [closed, setClosed] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  const tags = useMemo(() => parseMentions(text, data.roles), [text, data.roles]);
  const known = (tag: string) => tag === EVERYONE || data.roles.some((r) => r.name === tag) || data.crew.some((c) => c.label === tag);
  const to = tags.length ? tags : last.filter(known);
  const labels = [...new Set(to.flatMap((t) => (t === EVERYONE ? data.who.sessions.map((s) => s.label) : [t])))];
  const card = useMemo(() => {
    const words = new Set(text.match(/[A-Za-z][\w-]*-\d+/g));
    const cards = words.size ? data.cards.filter((c) => words.has(c.id)) : [];
    return cards.length === 1 ? cards[0]!.id : undefined;
  }, [text, data.cards]);

  const typing = tagAt(text, caret);
  const options = typing && typing.start !== closed ? tagOptions(data).filter((o) => o.tag.includes(typing.query)) : [];
  const active = Math.min(marked, options.length - 1);

  /** Puts the caret at `at` once React has written the new text. */
  const place = (at: number) => {
    setCaret(at);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(at, at);
    });
  };
  const pick = (tag: string) => {
    if (!typing) return;
    const rest = text.slice(caret).replace(/^[\w#-]*\s?/, "");
    const head = `${text.slice(0, typing.start)}@${tag} `;
    setText(head + rest);
    setMarked(0);
    place(head.length);
  };

  // "Message" and "Reply" elsewhere name the agent in the URL.
  useEffect(() => {
    if (!preset) return;
    // A draft of nothing but tags was a "Message" the owner did not go on with.
    const written = !!text.replace(/@[\w#-]+/g, "").trim();
    if (known(preset) && !(written && tags.includes(preset))) {
      const next = `@${preset} ${written ? text : ""}`;
      setText(next);
      place(next.length);
    } else place(text.length);
    void navigate({ to: ".", search: (s: Record<string, unknown>) => ({ ...s, to: undefined }), replace: true });
  }, [preset]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = !!text.trim() && labels.length > 0 && !sending;
  const send = async () => {
    if (!ready) return;
    setSending(true);
    await act(async () => {
      // The message itself shows whether it was delivered.
      await projectApi<SendResponse>(project, "POST", "send", { to: labels, text, card });
      // What was typed while it was sent stays.
      if (box.current?.value === text) setText("");
      setLast(to);
    });
    setSending(false);
    box.current?.focus();
  };

  return (
    <form
      className="relative shrink-0 border-t px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {options.length > 0 && (
        <div role="listbox" aria-label="Agents to tag" className="absolute bottom-full left-4 z-20 -mb-2 max-h-72 w-80 overflow-auto rounded-lg bg-popover p-1 text-[13px] text-popover-foreground shadow-md ring-1 ring-foreground/10">
          {options.map((o, n) => (
            <button
              key={o.tag}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={n === active}
              ref={n === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1 text-left", n === active && "bg-accent")}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => n !== active && setMarked(n)}
              onClick={() => pick(o.tag)}
            >
              <span className="w-5 shrink-0 text-center leading-none">{o.emoji}</span>
              <span className="font-mono">@{o.tag}</span>
              {o.hint && <span className="min-w-0 truncate text-xs text-muted-foreground">{o.hint}</span>}
              {o.state && <StatusDot state={o.state} className="ml-auto text-xs text-muted-foreground" />}
            </button>
          ))}
        </div>
      )}
      <InputGroup>
        <InputGroupTextarea
          ref={box}
          value={text}
          rows={2}
          aria-label="Message to the team"
          placeholder="Message the team; @ tags an agent"
          className="max-h-60 min-h-14 text-sm"
          onChange={(e) => {
            setText(e.currentTarget.value);
            setCaret(e.currentTarget.selectionStart);
            setMarked(0);
            setClosed(null);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (options.length) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setMarked((active + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
                return;
              }
              if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                e.preventDefault();
                pick(options[active]!.tag);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setClosed(typing!.start);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <InputGroupAddon align="block-end" className="flex flex-wrap items-center gap-1.5 text-xs font-normal">
          {to.length > 0 ? (
            <>
              <span>To</span>
              {to.map((t) => (
                <span key={t} className={cn(chip, "inline-flex items-center gap-1 font-mono text-foreground")}>
                  @{t}
                  {!tags.length && (
                    <button type="button" aria-label={`Do not send to ${t}`} className="text-muted-foreground hover:text-foreground" onClick={() => setLast(last.filter((x) => x !== t))}>
                      <XIcon className="size-3" />
                    </button>
                  )}
                </span>
              ))}
              {!labels.length && <span className="text-warn">no session is running</span>}
              {card && <span className={cn(chip, "font-mono")}>{card}</span>}
            </>
          ) : (
            <span>Tag an agent with @ to choose who gets this</span>
          )}
          <InputGroupButton type="submit" size="sm" variant="default" className="ml-auto aria-disabled:opacity-50" aria-disabled={!ready} title="Enter sends, Shift+Enter adds a line">
            <SendIcon /> Send
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
