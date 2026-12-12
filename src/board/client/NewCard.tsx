// Board client: the new card dialog.
import { Button, Group, Modal, NativeSelect, Stack, Textarea, TextInput } from "@mantine/core";
import type { FormEvent } from "react";
import { api, type BoardData } from "./api.ts";
import { act } from "./notify.ts";

export function NewCard({ data, onClose }: { data: BoardData; onClose: () => void }) {
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const f = (name: string) => String(form.get(name) ?? "");
    void act(async () => {
      const out = await api<{ card: { id: string } }>("POST", "cards/create", {
        prefix: f("prefix"),
        title: f("title"),
        status: f("status"),
        severity: f("severity"),
        flow: f("flow"),
        assignee: f("assignee"),
        note: f("note"),
        fields: f("description") ? { description: f("description") } : undefined,
      });
      onClose();
      return `created ${out.card.id}`;
    });
  };
  return (
    <Modal opened onClose={onClose} title="New card" size="lg">
      <form onSubmit={submit}>
        <Stack gap="xs">
          <NativeSelect label="prefix" name="prefix" data={Object.keys(data.prefixes)} />
          <TextInput label="title" name="title" required data-autofocus />
          <NativeSelect label="status" name="status" data={data.statuses} defaultValue={data.statuses.includes("open") ? "open" : data.statuses[0]} />
          <TextInput label="severity" name="severity" />
          <TextInput label="flow" name="flow" placeholder="e.g. product (empty = none)" />
          <NativeSelect label="assignee" name="assignee" data={[{ value: "", label: "—" }, ...data.roles.map((r) => r.name)]} />
          <TextInput label="note" name="note" />
          <Textarea label="description" name="description" rows={6} />
          <Group justify="flex-end">
            <Button type="submit">Create</Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
