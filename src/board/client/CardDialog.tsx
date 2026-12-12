// Board client: the card dialog (move, assign, fields, comments, history) and its raw field editor.
import { Badge, Box, Button, Checkbox, Group, JsonInput, List, Modal, NativeSelect, Paper, Stack, Text, Textarea, TextInput, Title } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { api, type BoardCard, type BoardData, type CardEvent } from "./api.ts";
import { RESERVED, when, wrap } from "./format.ts";
import { act } from "./notify.ts";

/** Fields shown in the dialog's own controls rather than the field list. */
const SHOWN = ["title", "severity", "assignee", "flow"];

const fieldsOf = (c: BoardCard) => Object.fromEntries(Object.entries(c).filter(([k]) => !RESERVED.includes(k)));

export function CardDialog({ data, id, onClose }: { data: BoardData; id: string; onClose: () => void }) {
  const card = data.cards.find((c) => c.id === id);
  /** Raw field editing: the card as it was when editing started (its `at` guards the save) and the edited JSON. */
  const [raw, setRaw] = useState<{ base: BoardCard; text: string } | null>(null);
  useEffect(() => {
    if (!card) onClose();
  }, [card, onClose]);
  if (!card) return null;

  const save = (edit: { base: BoardCard; text: string }) =>
    act(async () => {
      let edited: unknown;
      try {
        edited = JSON.parse(edit.text);
      } catch {
        throw new Error("not valid JSON");
      }
      if (typeof edited !== "object" || edited === null || Array.isArray(edited)) throw new Error("fields must be a JSON object");
      const before = fieldsOf(edit.base);
      const set: Record<string, unknown> = {};
      const unset: string[] = [];
      for (const [k, v] of Object.entries(edited)) {
        if (RESERVED.includes(k)) throw new Error(`${k} is engine-owned`);
        if (JSON.stringify(v) !== JSON.stringify(before[k])) set[k] = v;
      }
      for (const k of Object.keys(before)) if (!(k in edited)) unset.push(k);
      if (!Object.keys(set).length && !unset.length) return "nothing changed";
      await api("POST", "cards/update", { id: edit.base.id, set, unset, expectAt: edit.base.at });
      setRaw(null);
      return `saved ${edit.base.id}`;
    });

  return (
    <Modal opened onClose={onClose} size="xl" title={<Text fw={600}>{`${card.id} · ${card.title ?? ""}`}</Text>}>
      <Group gap="xs" mb="sm">
        <Button size="xs" variant="default" onClick={() => setRaw(raw ? null : { base: card, text: JSON.stringify(fieldsOf(card), null, 2) })}>
          {raw ? "Card view" : "Edit fields"}
        </Button>
        {raw && (
          <Button size="xs" onClick={() => void save(raw)}>
            Save fields
          </Button>
        )}
      </Group>
      {raw ? (
        <JsonInput
          value={raw.text}
          onChange={(text) => setRaw({ ...raw, text })}
          autosize
          minRows={16}
          maxRows={32}
          spellCheck={false}
          styles={{ input: { fontFamily: "var(--mantine-font-family-monospace)", fontSize: 12 } }}
        />
      ) : (
        <CardView key={card.id} data={data} card={card} />
      )}
    </Modal>
  );
}

function CardView({ data, card: c }: { data: BoardData; card: BoardCard }) {
  const comments = (Array.isArray(c.comments) ? c.comments : []).filter((x) => x && typeof x === "object");
  const lastAgent = [...comments].reverse().find((x) => x.by !== "owner")?.by;
  const [moveTo, setMoveTo] = useState(c.status);
  const [moveNote, setMoveNote] = useState("");
  const [assignTo, setAssignTo] = useState(c.assignee ?? "");
  const [text, setText] = useState("");
  const [to, setTo] = useState<string[]>(() => {
    const preset = lastAgent || c.next;
    return preset ? [preset] : [];
  });
  const history = useQuery({
    queryKey: ["history", c.id],
    queryFn: async () => (await api<{ events: CardEvent[] }>("GET", `cards/${encodeURIComponent(c.id)}/history`)).events,
  });
  const fields = Object.entries(c).filter(([k]) => !RESERVED.includes(k) && !SHOWN.includes(k));

  const move = () =>
    act(async () => {
      const note = moveNote.trim();
      if (moveTo === c.status) throw new Error(`${c.id} is already ${moveTo}`);
      if (!note) throw new Error("a status change needs a note");
      await api("POST", "cards/move", { id: c.id, to: moveTo, note, expectAt: c.at });
      setMoveNote("");
      return `${c.id} → ${moveTo}`;
    });
  const assign = () =>
    act(async () => {
      await api(
        "POST",
        "cards/update",
        assignTo ? { id: c.id, set: { assignee: assignTo }, expectAt: c.at } : { id: c.id, unset: ["assignee"], expectAt: c.at },
      );
      return c.id + (assignTo ? ` assigned to ${assignTo}` : " unassigned");
    });
  const send = () =>
    act(async () => {
      const body = text.trim();
      if (!body) throw new Error("comment is empty");
      await api("POST", "cards/comment", { id: c.id, text: body, to });
      setText("");
      return `commented on ${c.id}`;
    });

  return (
    <Stack gap="md">
      <Group gap={6}>
        <Badge variant="outline" color="gray">
          {c.status}
        </Badge>
        {c.severity && (
          <Badge variant="light" color="gray">
            severity {c.severity}
          </Badge>
        )}
        {c.flow && (
          <Badge variant="light" color="gray">
            {c.flow}
          </Badge>
        )}
        {c.next && <Badge>→ {c.next}</Badge>}
        <Text size="xs" c="dimmed">
          {c.by} · {when(c.at)}
        </Text>
      </Group>
      {c.note && (
        <Paper p="xs" bg="var(--mantine-color-default-hover)" style={{ borderLeft: "3px solid var(--mantine-primary-color-filled)" }}>
          <Text size="sm" style={wrap}>
            {c.note}
          </Text>
        </Paper>
      )}
      <Group gap="xs" align="center">
        <Text size="xs" c="dimmed" w={60}>
          status
        </Text>
        <NativeSelect size="xs" value={moveTo} onChange={(e) => setMoveTo(e.currentTarget.value)} data={data.statuses} />
        <TextInput
          size="xs"
          style={{ flex: 1 }}
          placeholder="note (why) — required to move"
          value={moveNote}
          onChange={(e) => setMoveNote(e.currentTarget.value)}
        />
        <Button size="xs" onClick={() => void move()}>
          Move
        </Button>
      </Group>
      <Group gap="xs" align="center">
        <Text size="xs" c="dimmed" w={60}>
          assignee
        </Text>
        <NativeSelect
          size="xs"
          value={assignTo}
          onChange={(e) => setAssignTo(e.currentTarget.value)}
          data={[{ value: "", label: "— none —" }, ...data.roles.map((r) => r.name)]}
        />
        <Button size="xs" variant="default" onClick={() => void assign()}>
          Assign
        </Button>
      </Group>
      {fields.length > 0 && <Fields entries={fields} />}
      <Title order={5}>Comments · {comments.length}</Title>
      {comments.map((cm, i) => (
        <Paper key={i} withBorder p="xs" bg={cm.by === "owner" ? "var(--mantine-color-default-hover)" : undefined}>
          <Group gap={6}>
            <Text size="xs" fw={700}>
              {cm.by}
              {cm.byInstance ? `#${cm.byInstance}` : ""}
            </Text>
            <Text size="xs" c="dimmed">
              {when(cm.at)}
            </Text>
            {Array.isArray(cm.to) && cm.to.length > 0 && (
              <>
                <Text size="xs" c="dimmed">
                  →
                </Text>
                {cm.to.map((r) => (
                  <Badge key={r} size="xs" color={r === "owner" ? "orange" : "gray"} variant={r === "owner" ? "filled" : "light"}>
                    {r}
                  </Badge>
                ))}
              </>
            )}
          </Group>
          <Text size="sm" style={wrap}>
            {cm.text}
          </Text>
        </Paper>
      ))}
      <Textarea
        rows={3}
        placeholder="Comment (Ctrl+Enter sends)"
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send();
        }}
      />
      <Group gap="xs">
        <Text size="xs" c="dimmed">
          to
        </Text>
        <Checkbox.Group value={to} onChange={setTo}>
          <Group gap="xs">
            {data.roles.map((r) => (
              <Checkbox key={r.name} size="xs" value={r.name} label={r.name} />
            ))}
          </Group>
        </Checkbox.Group>
        <Box style={{ flex: 1 }} />
        <Button size="xs" onClick={() => void send()}>
          Comment
        </Button>
      </Group>
      <Title order={5}>History</Title>
      <Stack gap={2}>
        {history.isPending ? (
          <Text size="xs" c="dimmed">
            loading…
          </Text>
        ) : history.error ? (
          <Text size="xs" c="red">
            {history.error.message}
          </Text>
        ) : history.data.length ? (
          history.data.map((e, i) => <HistoryLine key={i} e={e} />)
        ) : (
          <Text size="xs" c="dimmed">
            no recorded changes yet (history starts with this hub version)
          </Text>
        )}
      </Stack>
    </Stack>
  );
}

function HistoryLine({ e }: { e: CardEvent }) {
  const change = e.to ? ` ${e.from ? `${e.from} → ` : ""}${e.to}` : "";
  const extra = (e.recipients ? ` → ${e.recipients.join(", ")}` : "") + (e.fields?.length ? ` ${e.fields.join(", ")}` : "");
  return (
    <Text size="xs">
      <Text span inherit c="dimmed">
        {when(e.at)}
      </Text>{" "}
      <b>{e.actor}</b> {e.op}
      {change + extra}
      {e.note && (
        <Text span inherit c="dimmed">
          {" "}
          — {e.note}
        </Text>
      )}
    </Text>
  );
}

function Fields({ entries, nested }: { entries: [string, unknown][]; nested?: boolean }) {
  return (
    <Box
      style={{
        display: "grid",
        gridTemplateColumns: "max-content minmax(0, 1fr)",
        gap: "6px 14px",
        ...(nested ? { paddingLeft: 8, borderLeft: "2px solid var(--mantine-color-default-border)" } : {}),
      }}
    >
      {entries.map(([k, v]) => (
        <Fragment key={k}>
          <Text size="xs" c="dimmed">
            {k}
          </Text>
          <Box miw={0}>
            <Value v={v} />
          </Box>
        </Fragment>
      ))}
    </Box>
  );
}

function Value({ v }: { v: unknown }): ReactNode {
  if (v === null || v === undefined || v === "") {
    return (
      <Text size="sm" c="dimmed">
        —
      </Text>
    );
  }
  if (typeof v === "string") {
    return (
      <Text size="sm" style={wrap}>
        {v}
      </Text>
    );
  }
  if (Array.isArray(v)) {
    if (!v.length) {
      return (
        <Text size="sm" c="dimmed">
          none
        </Text>
      );
    }
    if (v.every((x) => x === null || (typeof x !== "object" && String(x).length <= 40))) {
      return (
        <Group gap={4}>
          {v.map((x, i) => (
            <Badge key={i} variant="light" color="gray">
              {String(x ?? "")}
            </Badge>
          ))}
        </Group>
      );
    }
    return (
      <List size="sm">
        {v.map((x, i) => (
          <List.Item key={i}>
            <Value v={x} />
          </List.Item>
        ))}
      </List>
    );
  }
  if (typeof v === "object") return <Fields entries={Object.entries(v)} nested />;
  return <Text size="sm">{String(v)}</Text>;
}
