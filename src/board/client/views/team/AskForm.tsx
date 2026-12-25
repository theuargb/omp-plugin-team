import { useState } from "react";
import { projectApi, type AskDecision, type AskInput, type BoardAsk } from "@/api.ts";
import { useProject } from "@/project.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { act } from "@/notify.ts";
import { ConfirmPopover } from "@/shell/ConfirmPopover.tsx";
import { Time } from "@/shell/Time.tsx";

type Field = BoardAsk["fields"][number];

/** Unsent answers by ask id: the form unmounts when its pane closes and while a session re-registers with the hub. */
const drafts = new Map<string, AskInput[]>();

function initial(field: Field): AskInput {
  switch (field.kind) {
    case "text": return { kind: "text", text: field.value };
    case "card": return { kind: "card", verdict: null };
    case "choice": return { kind: "choice", checked: field.options.flatMap((o, i) => o.checked && !o.disabled ? [i] : []) };
  }
}

function Control({ field, input, name, update }: { field: Field; input: AskInput; name: string; update: (next: AskInput) => void }) {
  if (field.kind === "text" && input.kind === "text") {
    const props = { "aria-label": field.question, value: input.text, placeholder: field.placeholder };
    const change = (text: string) => update({ kind: "text", text });
    const type = ["number", "date", "email", "url"].includes(field.type) ? field.type : "text";
    return field.multiline ? <Textarea {...props} onChange={(e) => change(e.target.value)} /> : <Input {...props} type={type} onChange={(e) => change(e.target.value)} />;
  }
  if (field.kind === "card" && input.kind === "card") {
    return <>
      <div className="flex flex-wrap gap-3">
        {[true, false, null].map((verdict) => (
          <label key={String(verdict)} className="flex items-center gap-1.5">
            <input type="radio" name={name} checked={input.verdict === verdict} onChange={() => update({ ...input, verdict })} />
            {verdict === null ? "Skip" : verdict ? field.yes : field.no}
          </label>
        ))}
      </div>
      <Input aria-label={`Note for ${field.question}`} placeholder="Optional note" value={input.note ?? ""} onChange={(e) => update({ ...input, note: e.target.value })} />
    </>;
  }
  if (field.kind !== "choice" || input.kind !== "choice") return null;
  const select = (checked: number[], other?: string) => update({ ...input, checked, other, notes: input.notes?.filter((n) => checked.includes(n.index)) });
  const toggle = (i: number, on: boolean) => select(!on ? input.checked.filter((n) => n !== i) : field.multi ? [...input.checked, i] : [i], field.multi ? input.other : undefined);
  const options = field.select && field.options.map((o, i) => <NativeSelectOption key={i} value={i} disabled={o.disabled}>{o.label}</NativeSelectOption>);
  return <>
    {field.select ? field.multi ? (
      <select multiple aria-label={field.question} className="w-full rounded-md border bg-background p-1" value={input.checked.map(String)}
        onChange={(e) => select(Array.from(e.target.selectedOptions, (o) => Number(o.value)))}>{options}</select>
    ) : (
      <NativeSelect className="w-full" aria-label={field.question} value={input.checked[0] ?? ""} onChange={(e) => select(e.target.value === "" ? [] : [Number(e.target.value)])}>
        <NativeSelectOption value="">Choose…</NativeSelectOption>
        {options}
      </NativeSelect>
    ) : field.options.map((o, i) => (
      <label key={i} className="flex items-baseline gap-2 has-disabled:opacity-50">
        <input type={field.multi ? "checkbox" : "radio"} name={name} disabled={o.disabled} checked={input.checked.includes(i)} onChange={(e) => toggle(i, e.target.checked)} />
        {o.label}
      </label>
    ))}
    {field.other && <Input aria-label={`Other answer for ${field.question}`} placeholder="Other…" value={input.other ?? ""}
      onChange={(e) => select(field.multi ? input.checked : [], e.target.value)} />}
    {input.checked.map((index) => {
      const label = field.options[index].label;
      return <Input key={index} aria-label={`Note for ${label}`} placeholder={`Optional note for ${label}`} value={input.notes?.find((n) => n.index === index)?.text ?? ""}
        onChange={(e) => {
          const notes = input.notes?.filter((n) => n.index !== index) ?? [];
          if (e.target.value) notes.push({ index, text: e.target.value });
          update({ ...input, notes });
        }} />;
    })}
  </>;
}

export function AskForm({ ask }: { ask: BoardAsk }) {
  const project = useProject();
  const [inputs, setInputs] = useState(() => drafts.get(ask.id) ?? ask.fields.map(initial));
  const update = (i: number, next: AskInput) => {
    const all = inputs.map((v, j) => i === j ? next : v);
    drafts.set(ask.id, all);
    setInputs(all);
  };
  const [sending, setSending] = useState(false);
  const send = async (decision: AskDecision) => {
    if (sending) return;
    setSending(true);
    const delivered = await act(async () => (await projectApi<{ detail: string }>(project, "POST", `asks/${encodeURIComponent(ask.id)}/answer`, decision)).detail);
    if (delivered) drafts.delete(ask.id);
    else setSending(false);
  };
  return (
    <form noValidate className="flex min-w-0 flex-col gap-3 rounded-lg border border-warn/50 p-3 wrap-anywhere" onSubmit={(e) => {
      e.preventDefault();
      void send({ action: "submit", inputs });
    }}>
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
        <span className="font-medium text-warn">Waiting for you · {ask.label}</span>
        <Time at={ask.at} className="text-muted-foreground" />
      </div>
      {ask.hasMedia && <p className="text-xs text-muted-foreground">View images in the omp terminal</p>}
      {ask.fields.map((field, i) => (
        <fieldset key={i} disabled={sending} className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1.5 font-medium whitespace-pre-wrap">{field.question}{field.kind !== "card" && field.required && <span className="text-warn"> *</span>}</legend>
          {field.context && <p className="whitespace-pre-wrap text-muted-foreground">{field.context}</p>}
          <Control field={field} name={`answer-${i}`} input={inputs[i]} update={(next) => update(i, next)} />
        </fieldset>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={sending}>Submit answer</Button>
        <ConfirmPopover title="Cancel this ask and end the agent’s current turn?" action="Cancel ask" onConfirm={() => void send({ action: "cancel" })}>
          <Button size="sm" type="button" variant="ghost" disabled={sending}>Cancel ask…</Button>
        </ConfirmPopover>
      </div>
    </form>
  );
}
