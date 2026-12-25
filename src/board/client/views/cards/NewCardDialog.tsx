// Board client: the New card dialog (creation stays modal). On success the new card opens in the pane.
import { useNavigate } from "@tanstack/react-router";
import type { FormEvent } from "react";
import { setNewCardOpen, useNewCardOpen } from "@/actions.ts";
import { boardQuery, projectApi, type BoardData, queryClient } from "@/api.ts";
import { useProject } from "@/project.ts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { act } from "@/notify.ts";

export function NewCardDialog({ data }: { data: BoardData }) {
  const project = useProject();
  const open = useNewCardOpen();
  const navigate = useNavigate();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const f = (name: string) => String(form.get(name) ?? "");
    void act(async () => {
      const out = await projectApi<{ card: { id: string } }>(project, "POST", "cards/create", {
        prefix: f("prefix"),
        title: f("title"),
        status: f("status"),
        severity: f("severity"),
        flow: f("flow"),
        assignee: f("assignee"),
        note: f("note"),
        fields: f("description") ? { description: f("description") } : undefined,
        checklist: f("checklist")
          .split("\n")
          .filter((line) => line.trim()),
      });
      setNewCardOpen(false);
      // The pane closes for a card the board does not have yet: load it first.
      await queryClient.refetchQueries({ queryKey: boardQuery(project).queryKey });
      void navigate({ to: "/cards/$cardId", params: { cardId: out.card.id }, search: true });
      return `created ${out.card.id}`;
    });
  };
  const field = (label: string, node: React.ReactNode) => (
    <div className="grid grid-cols-[84px_minmax(0,1fr)] items-center gap-2">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {node}
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={setNewCardOpen}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New card</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-2">
          {field(
            "prefix",
            <NativeSelect name="prefix" className="w-full">
              {Object.keys(data.prefixes).map((p) => (
                <NativeSelectOption key={p} value={p}>
                  {p}
                </NativeSelectOption>
              ))}
            </NativeSelect>,
          )}
          {field("title", <Input name="title" required autoFocus />)}
          {field(
            "status",
            <NativeSelect name="status" className="w-full" defaultValue={data.statuses.includes("open") ? "open" : data.statuses[0]}>
              {data.statuses.map((s) => (
                <NativeSelectOption key={s} value={s}>
                  {s}
                </NativeSelectOption>
              ))}
            </NativeSelect>,
          )}
          {field("severity", <Input name="severity" />)}
          {field("flow", <Input name="flow" placeholder="e.g. product (empty = none)" />)}
          {field(
            "assignee",
            <NativeSelect name="assignee" className="w-full">
              <NativeSelectOption value="">—</NativeSelectOption>
              {data.roles.map((r) => (
                <NativeSelectOption key={r.name} value={r.name}>
                  {r.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>,
          )}
          {field("note", <Input name="note" />)}
          {field("description", <Textarea name="description" rows={6} />)}
          {data.checklists && field("checklist", <Textarea name="checklist" rows={3} placeholder="What to implement, one item per line" />)}
          <DialogFooter>
            <Button type="submit">Create</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
