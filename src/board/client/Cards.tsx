// Board client: the Cards tab (kanban from config columns, filters, drag to move, new card, card dialog). Every change
// goes through the workflow engine as `owner`.
import { Badge, Button, Group, NativeSelect, Paper, Stack, Text, TextInput } from "@mantine/core";
import { useLocalStorage } from "@mantine/hooks";
import { useCallback, useState } from "react";
import { api, type BoardCard, type BoardData } from "./api.ts";
import { CardDialog } from "./CardDialog.tsx";
import { sevColor, when } from "./format.ts";
import { NewCard } from "./NewCard.tsx";
import { act, fail } from "./notify.ts";

interface Filters {
  prefix: string;
  q: string;
  waits: string;
  next: string;
  assignee: string;
}
const NO_FILTERS: Filters = { prefix: "", q: "", waits: "", next: "", assignee: "" };

function visible(cards: BoardCard[], f: Filters): BoardCard[] {
  const q = f.q.toLowerCase();
  return cards.filter(
    (c) =>
      (!f.prefix || c.id.startsWith(`${f.prefix}-`)) &&
      (!q || `${c.id} ${c.title}`.toLowerCase().includes(q)) &&
      (!f.waits || c.ownerPing) &&
      (!f.next || (f.next === "-" ? c.next === null : c.next === f.next)) &&
      (!f.assignee || (f.assignee === "-" ? !c.assignee : c.assignee === f.assignee)),
  );
}

/** Owner pings first, then severity, then most recent. */
const byPriority = (a: BoardCard, b: BoardCard) =>
  Number(b.ownerPing) - Number(a.ownerPing) ||
  String(a.severity ?? "~").localeCompare(String(b.severity ?? "~")) ||
  String(b.at).localeCompare(String(a.at));

export function Cards({ data }: { data: BoardData }) {
  const [stored, setStored] = useLocalStorage<Filters>({ key: "omp-team.filters", defaultValue: NO_FILTERS, getInitialValueInEffect: false });
  const filters = { ...NO_FILTERS, ...stored };
  const setFilter = (key: keyof Filters, value: string) => setStored({ ...filters, [key]: value });
  const [openId, setOpenId] = useState<string | null>(null);
  const closeCard = useCallback(() => setOpenId(null), []);
  const [creating, setCreating] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const shown = visible(data.cards, filters);
  const roles = data.roles.map((r) => r.name);

  const drop = (id: string, column: string) => {
    const c = data.cards.find((x) => x.id === id);
    if (!c || c.column === column) return;
    const to = c.drops[column];
    if (!to) {
      fail(`${c.id} cannot be dropped there`);
      return;
    }
    const note = window.prompt(`Move ${c.id} ${c.status} → ${to}. Note (why):`, "owner: moved on the board");
    if (note === null) return;
    void act(async () => {
      await api("POST", "cards/move", { id: c.id, to, note, expectAt: c.at });
      return `${c.id} → ${to}`;
    });
  };

  return (
    <>
      <Group px="md" py="xs" gap="xs">
        <Button size="xs" onClick={() => setCreating(true)}>
          + New card
        </Button>
        <NativeSelect
          size="xs"
          value={filters.prefix}
          onChange={(e) => setFilter("prefix", e.currentTarget.value)}
          data={[{ value: "", label: "all prefixes" }, ...Object.entries(data.prefixes).map(([p, role]) => ({ value: p, label: `${p} · ${role}` }))]}
        />
        <NativeSelect
          size="xs"
          value={filters.waits}
          onChange={(e) => setFilter("waits", e.currentTarget.value)}
          data={[
            { value: "", label: "all cards" },
            { value: "me", label: "waits on me" },
          ]}
        />
        <NativeSelect
          size="xs"
          value={filters.next}
          onChange={(e) => setFilter("next", e.currentTarget.value)}
          data={[
            { value: "", label: "next: anyone" },
            ...roles.map((r) => ({ value: r, label: `next: ${r}` })),
            { value: "-", label: "next: nobody" },
          ]}
        />
        <NativeSelect
          size="xs"
          value={filters.assignee}
          onChange={(e) => setFilter("assignee", e.currentTarget.value)}
          data={[
            { value: "", label: "assignee: any" },
            { value: "-", label: "unassigned" },
            ...roles.map((r) => ({ value: r, label: `@${r}` })),
          ]}
        />
        <TextInput size="xs" placeholder="search" value={filters.q} onChange={(e) => setFilter("q", e.currentTarget.value)} />
        <Text size="xs" c="dimmed">
          {data.trackerDir} — {shown.length} cards · drag a card to move it
        </Text>
      </Group>
      <Group align="stretch" wrap="nowrap" gap="sm" px="md" pb="md" style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        {data.columns.map((col) => {
          const cards = shown.filter((c) => c.column === col.id).sort(byPriority);
          return (
            <Paper
              key={col.id}
              p="xs"
              radius="md"
              bg="var(--mantine-color-default-hover)"
              style={{
                flex: "1 0 230px",
                maxWidth: 420,
                display: "flex",
                flexDirection: "column",
                minHeight: 0,
                outline: over === col.id ? "2px dashed var(--mantine-primary-color-filled)" : undefined,
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(col.id);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                drop(e.dataTransfer.getData("text/plain"), col.id);
              }}
            >
              <Group justify="space-between" mb="xs">
                <Text size="sm" fw={600}>
                  {col.label}
                </Text>
                <Text size="sm" c="dimmed">
                  {cards.length}
                </Text>
              </Group>
              <Stack gap="xs" style={{ overflow: "auto" }}>
                {cards.map((c) => (
                  <CardTile key={c.id} card={c} onOpen={() => setOpenId(c.id)} />
                ))}
              </Stack>
            </Paper>
          );
        })}
      </Group>
      {creating && <NewCard data={data} onClose={() => setCreating(false)} />}
      {openId && <CardDialog data={data} id={openId} onClose={closeCard} />}
    </>
  );
}

function CardTile({ card: c, onOpen }: { card: BoardCard; onOpen: () => void }) {
  const comments = Array.isArray(c.comments) ? c.comments.length : 0;
  const meta = [c.by && `${c.by} ${when(c.at)}`, c.note].filter(Boolean).join(" · ");
  return (
    <Paper withBorder p="xs" draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", c.id)} onClick={onOpen} style={{ cursor: "pointer" }}>
      <Group gap={6} mb={4}>
        <Badge size="xs" radius="sm" color={sevColor(c.severity)}>
          {c.severity || "–"}
        </Badge>
        <Text size="xs" fw={700}>
          {c.id}
        </Text>
      </Group>
      <Text size="sm" fw={600} lh={1.3}>
        {c.title || "(untitled)"}
      </Text>
      <Group gap={4} mt={6}>
        {c.ownerPing && (
          <Badge size="xs" color="orange">
            waits on you
          </Badge>
        )}
        {comments > 0 && (
          <Badge size="xs" variant="light" color="gray">
            💬 {comments}
          </Badge>
        )}
        {c.next && <Badge size="xs">→ {c.next}</Badge>}
        {c.assignee && (
          <Badge size="xs" variant="light" color="gray">
            @{c.assignee}
          </Badge>
        )}
        {c.flow && (
          <Badge size="xs" variant="light" color="gray">
            {c.flow}
          </Badge>
        )}
        <Badge size="xs" variant="outline" color="gray">
          {c.status}
        </Badge>
      </Group>
      {meta && (
        <Text size="xs" c="dimmed" mt={4}>
          {meta}
        </Text>
      )}
    </Paper>
  );
}
