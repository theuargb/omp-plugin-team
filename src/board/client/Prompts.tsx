// Board client: the Prompts tab (role prompt files with the roles using each; editor with stale-write protection).
// The editor holds its own copy of the file, so list refreshes never touch what is being typed.
import { Badge, Button, Group, Paper, Stack, Text, Textarea } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type PromptFile } from "./api.ts";
import { act } from "./notify.ts";

interface Editing {
  path: string;
  /** mtime the file had when opened or last saved; null = it does not exist yet. */
  mtime: number | null;
  text: string;
  dirty: boolean;
}

export function Prompts() {
  const list = useQuery({ queryKey: ["prompts"], queryFn: async () => (await api<{ prompts: PromptFile[] }>("GET", "prompts")).prompts });
  const [open, setOpen] = useState<Editing | null>(null);
  const info = list.data?.find((p) => p.path === open?.path);
  const keepEdits = () => !open?.dirty || window.confirm(`Discard unsaved changes to ${open.path}?`);

  const save = () => {
    if (!open) return;
    const saving = open;
    void act(async () => {
      const out = await api<{ prompt: PromptFile }>("POST", "prompts/save", { path: saving.path, text: saving.text, expectMtime: saving.mtime });
      setOpen((cur) => (cur?.path === saving.path ? { ...cur, mtime: out.prompt.mtime, dirty: cur.text !== saving.text } : cur));
      return `saved ${saving.path}; roles get it on their next turn`;
    });
  };
  const create = () => {
    const name = window.prompt("New prompt file in .agents/prompts/ (name.md):", "agent-new.md");
    if (!name || !keepEdits()) return;
    const path = `.agents/prompts/${name.endsWith(".md") ? name : `${name}.md`}`;
    const text = `# ${name.replace(/\.md$/, "")}\n`;
    void act(async () => {
      const out = await api<{ prompt: PromptFile }>("POST", "prompts/save", { path, text, expectMtime: null });
      setOpen({ path: out.prompt.path, mtime: out.prompt.mtime, text, dirty: false });
      return `created ${out.prompt.path}`;
    });
  };

  return (
    <Stack gap={0} style={{ flex: 1, minHeight: 0 }}>
      <Text size="xs" c="dimmed" px="md" py="xs">
        role prompts: each bound session gets its prompt in the system prompt on every turn, so a save applies on the next turn
      </Text>
      <Group align="stretch" wrap="nowrap" gap="md" px="md" pb="md" style={{ flex: 1, minHeight: 0 }}>
        <Stack gap={6} w={320} style={{ overflow: "auto", flexShrink: 0 }}>
          {list.error && (
            <Text size="sm" c="red">
              {list.error.message}
            </Text>
          )}
          {list.data?.map((p) => (
            <Paper
              key={p.path}
              withBorder
              p="xs"
              style={{ cursor: "pointer", overflowWrap: "anywhere", borderColor: p.path === open?.path ? "var(--mantine-primary-color-filled)" : undefined }}
              onClick={() => {
                if (p.path !== open?.path && keepEdits()) setOpen({ path: p.path, mtime: p.missing ? null : p.mtime, text: p.text, dirty: false });
              }}
            >
              <Text size="sm">{p.path}</Text>
              <Group gap={4} mt={4}>
                {p.roles.map((r) => (
                  <Badge key={r} size="xs" variant="light" color="gray">
                    {r}
                  </Badge>
                ))}
                {p.missing && (
                  <Badge size="xs" color="orange">
                    missing
                  </Badge>
                )}
              </Group>
            </Paper>
          ))}
        </Stack>
        <Stack gap="xs" style={{ flex: 1, minWidth: 0 }}>
          <Group gap="xs">
            <Text fw={700} style={{ flex: 1 }}>
              {open
                ? `${open.path}${info?.roles.length ? ` · ${info.roles.join(", ")}` : ""}${info?.missing ? " (missing: Save creates it)" : ""}${open.dirty ? " •" : ""}`
                : "pick a file"}
            </Text>
            <Button size="xs" variant="default" onClick={create}>
              New prompt
            </Button>
            <Button size="xs" disabled={!open} onClick={save}>
              Save
            </Button>
          </Group>
          <Textarea
            disabled={!open}
            spellCheck={false}
            value={open?.text ?? ""}
            onChange={(e) => {
              const text = e.currentTarget.value;
              setOpen((cur) => cur && { ...cur, text, dirty: true });
            }}
            onKeyDown={(e) => {
              if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                save();
              }
            }}
            style={{ flex: 1, display: "flex", flexDirection: "column" }}
            styles={{
              wrapper: { flex: 1 },
              input: { height: "100%", fontFamily: "var(--mantine-font-family-monospace)", fontSize: 12 },
            }}
          />
        </Stack>
      </Group>
    </Stack>
  );
}
