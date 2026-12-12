// Board client: the Team tab (sessions with Start/Resume buttons, resource locks, schedules, message a role,
// undelivered inbox, owner notifications).
import { Badge, Button, Code, Group, Modal, NativeSelect, Stack, Table, Text, Textarea, TextInput, Title } from "@mantine/core";
import { type ReactNode, useState } from "react";
import { api, type BoardData, type RunRecord, type SendResponse, type WhoEntry } from "./api.ts";
import { localWhen, when, wrap } from "./format.ts";
import { act } from "./notify.ts";

const NO_TMUX = "needs tmux on the hub's PATH";

export function Team({ data }: { data: BoardData }) {
  const [log, setLog] = useState<{ title: string; text: string } | null>(null);
  return (
    <Stack px="md" pb="md" pt="xs" gap="lg" style={{ flex: 1, overflow: "auto" }}>
      <Text size="xs" c="dimmed">
        sessions bind with: omp-team start &lt;role&gt;, omp --team-role &lt;role&gt; or /team role &lt;role&gt;; Start opens one in tmux session “
        {data.tmuxSession}”
      </Text>
      <Section title="Sessions">
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>role</Table.Th>
              <Table.Th>state</Table.Th>
              <Table.Th>pid</Table.Th>
              <Table.Th>pending</Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>{sessionRows(data)}</Table.Tbody>
        </Table>
      </Section>
      <Section title="Locks">
        <Locks data={data} />
      </Section>
      {data.schedules.length > 0 && (
        <Section title="Schedules">
          <Schedules data={data} onLog={setLog} />
        </Section>
      )}
      <Section title="Message a role">
        <SendForm data={data} />
      </Section>
      <Section title={`Inbox (undelivered) · ${data.inbox.length}`}>
        {data.inbox.length ? (
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>to</Table.Th>
                <Table.Th>kind</Table.Th>
                <Table.Th>at</Table.Th>
                <Table.Th>content</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.inbox.map((i) => (
                <Table.Tr key={i.id}>
                  <Table.Td>{i.to}</Table.Td>
                  <Table.Td>{i.kind}</Table.Td>
                  <Table.Td>{when(i.at)}</Table.Td>
                  <Table.Td>
                    <Code block style={wrap}>
                      {i.content}
                    </Code>
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        ) : (
          <Dim>empty</Dim>
        )}
      </Section>
      <Section title={`Notifications · ${data.notices.length}`}>
        {data.notices.length ? (
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>at</Table.Th>
                <Table.Th>kind</Table.Th>
                <Table.Th>title</Table.Th>
                <Table.Th>text</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {data.notices.map((n, i) => (
                <Table.Tr key={i}>
                  <Table.Td>{when(n.at)}</Table.Td>
                  <Table.Td>{n.kind}</Table.Td>
                  <Table.Td>{n.title}</Table.Td>
                  <Table.Td>{n.text}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        ) : (
          <Dim>none</Dim>
        )}
      </Section>
      <Modal opened={log !== null} onClose={() => setLog(null)} title={log?.title} size="xl">
        <Code block style={wrap}>
          {log?.text}
        </Code>
      </Modal>
    </Stack>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <Title order={5} mb={6}>
        {title}
      </Title>
      {children}
    </div>
  );
}

function Dim({ children }: { children: ReactNode }) {
  return (
    <Text size="sm" c="dimmed">
      {children}
    </Text>
  );
}

/** Live sessions per role, then a row to start the next instance while the role has room for one. */
function sessionRows(data: BoardData): ReactNode[] {
  const rows: ReactNode[] = [];
  for (const r of data.roles) {
    const live = data.who.sessions.filter((s) => s.role === r.name);
    for (const s of live) {
      rows.push(
        <Table.Tr key={s.label}>
          <Table.Td fw={700}>{s.label}</Table.Td>
          <Table.Td>
            <Badge size="sm" color={s.busy ? "gray" : "green"} variant={s.busy ? "light" : "filled"}>
              {s.busy ? "working" : "idle"}
            </Badge>
          </Table.Td>
          <Table.Td>{s.pid}</Table.Td>
          <Table.Td>{s.pending}</Table.Td>
          <Table.Td />
        </Table.Tr>,
      );
    }
    if (live.length >= r.maxInstances) continue;
    const start = <StartButtons data={data} role={r.name} live={live} />;
    if (live.length) {
      rows.push(
        <Table.Tr key={`${r.name}+`}>
          <Table.Td c="dimmed">{r.name} + instance</Table.Td>
          <Table.Td />
          <Table.Td />
          <Table.Td />
          <Table.Td>{start}</Table.Td>
        </Table.Tr>,
      );
    } else {
      rows.push(
        <Table.Tr key={r.name}>
          <Table.Td>{r.name}</Table.Td>
          <Table.Td>
            <Badge size="sm" variant="light" color="gray">
              not running
            </Badge>
          </Table.Td>
          <Table.Td />
          <Table.Td>{data.who.idleRoles.find((i) => i.role === r.name)?.pending ?? ""}</Table.Td>
          <Table.Td>{start}</Table.Td>
        </Table.Tr>,
      );
    }
  }
  return rows;
}

/** Start (no kept session for the next free instance), or Resume / New (the roster keeps one). */
function StartButtons({ data, role, live }: { data: BoardData; role: string; live: WhoEntry[] }) {
  const [busy, setBusy] = useState(false);
  let instance = 1;
  while (live.some((s) => s.instance === instance)) instance++;
  const kept = data.roster.find((e) => e.role === role && e.instance === instance);
  const start = async (fresh: boolean) => {
    setBusy(true);
    await act(async () => (await api<{ detail: string }>("POST", "sessions/start", { role, fresh })).detail);
    setBusy(false);
  };
  const disabled = !data.tmux || busy;
  if (!kept) {
    return (
      <Button size="xs" disabled={disabled} title={data.tmux ? undefined : NO_TMUX} onClick={() => void start(false)}>
        Start
      </Button>
    );
  }
  return (
    <Group gap={4}>
      <Button
        size="xs"
        disabled={disabled}
        title={data.tmux ? `resume session ${kept.sessionId.slice(0, 8)} from ${when(kept.at)}` : NO_TMUX}
        onClick={() => void start(false)}
      >
        Resume
      </Button>
      <Button
        size="xs"
        variant="default"
        disabled={disabled}
        title={data.tmux ? `start a new session for ${kept.label}` : NO_TMUX}
        onClick={() => void start(true)}
      >
        New
      </Button>
    </Group>
  );
}

function Locks({ data }: { data: BoardData }) {
  if (!data.locks.length) return <Dim>no resources configured (team.jsonc: resources)</Dim>;
  const holder = (h: { label: string; pid: number; since: string; command: string }, prefix: string, key: string) => (
    <Text key={key} size="xs" c="dimmed">
      {prefix} <b>{h.label}</b> · pid {h.pid} · since {when(h.since)} · <Code>{h.command}</Code>
    </Text>
  );
  return (
    <Table>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>resource</Table.Th>
          <Table.Th>scope</Table.Th>
          <Table.Th>held</Table.Th>
          <Table.Th>holders · waiting</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {data.locks.map((l) => (
          <Table.Tr key={l.resource}>
            <Table.Td>
              <b>{l.resource}</b>
              {l.description && (
                <Text size="xs" c="dimmed">
                  {l.description}
                </Text>
              )}
            </Table.Td>
            <Table.Td>{l.scope}</Table.Td>
            <Table.Td>
              {l.holders.length}/{l.capacity}
            </Table.Td>
            <Table.Td>
              {l.holders.length || l.waiting.length ? (
                <>
                  {l.holders.map((h) => holder(h, `slot ${h.slot}:`, `h${h.slot}`))}
                  {l.waiting.map((w, i) => holder(w, "waiting:", `w${i}`))}
                </>
              ) : (
                <Dim>free</Dim>
              )}
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function Schedules({ data, onLog }: { data: BoardData; onLog: (log: { title: string; text: string }) => void }) {
  const run = (id: string) =>
    act(async () => {
      const out = await api<{ run: RunRecord }>("POST", `schedules/${encodeURIComponent(id)}/run`, {});
      return `${out.run.outcome}: ${out.run.detail}`;
    });
  const showLog = (id: string) =>
    act(async () => {
      const out = await api<{ file: string; text: string }>("GET", `schedules/${encodeURIComponent(id)}/log`);
      onLog({ title: `${id} · ${out.file}`, text: out.text || "(empty)" });
    });
  return (
    <Table>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>schedule</Table.Th>
          <Table.Th>role</Table.Th>
          <Table.Th>cron</Table.Th>
          <Table.Th>next</Table.Th>
          <Table.Th>last</Table.Th>
          <Table.Th />
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {data.schedules.map((s) => (
          <Table.Tr key={s.id}>
            <Table.Td>
              <b>{s.id}</b>
              <Text size="xs" c="dimmed">
                {s.prompt}
              </Text>
            </Table.Td>
            <Table.Td>{s.role}</Table.Td>
            <Table.Td>
              <Code>{s.cron}</Code>
            </Table.Td>
            <Table.Td>{s.next ? localWhen(s.next) : <Dim>off</Dim>}</Table.Td>
            <Table.Td>
              {s.running ? (
                <>
                  <Badge size="sm" color="green">
                    running
                  </Badge>{" "}
                  pid {s.running.pid} since {localWhen(s.running.since)}
                </>
              ) : s.last ? (
                <>
                  <Badge size="sm" variant="light" color={s.last.outcome === "failed" || s.last.outcome === "skipped" ? "red" : "gray"}>
                    {s.last.outcome}
                  </Badge>{" "}
                  {localWhen(s.last.at)}
                  <Text size="xs" c="dimmed">
                    {s.last.detail}
                  </Text>
                </>
              ) : (
                <Dim>never ran</Dim>
              )}
            </Table.Td>
            <Table.Td>
              <Group gap={4} wrap="nowrap">
                <Button size="xs" variant="default" onClick={() => void run(s.id)}>
                  Run now
                </Button>
                {(s.running || s.last?.log) && (
                  <Button size="xs" variant="default" onClick={() => void showLog(s.id)}>
                    Log
                  </Button>
                )}
              </Group>
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function SendForm({ data }: { data: BoardData }) {
  const targets = data.roles.flatMap((r) => [r.name, ...(r.maxInstances > 1 ? Array.from({ length: r.maxInstances }, (_, i) => `${r.name}#${i + 1}`) : [])]);
  const [picked, setTo] = useState("");
  const to = targets.includes(picked) ? picked : (targets[0] ?? "");
  const [verb, setVerb] = useState("");
  const [card, setCard] = useState("");
  const [text, setText] = useState("");
  const send = () =>
    act(async () => {
      const out = await api<SendResponse>("POST", "send", { to, verb, text, card });
      setText("");
      return `${out.status}: ${out.detail}`;
    });
  return (
    <Stack gap={6}>
      <Group gap="xs">
        <NativeSelect size="xs" value={to} onChange={(e) => setTo(e.currentTarget.value)} data={targets} />
        <NativeSelect size="xs" value={verb} onChange={(e) => setVerb(e.currentTarget.value)} data={[{ value: "", label: "(no verb)" }, ...data.verbs]} />
        <TextInput size="xs" placeholder="card id (optional)" value={card} onChange={(e) => setCard(e.currentTarget.value)} />
      </Group>
      <Group gap="xs" align="flex-start">
        <Textarea
          style={{ flex: 1 }}
          rows={3}
          placeholder="Message (it starts a turn when the role is running, else it waits in its inbox)"
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
        />
        <Button onClick={() => void send()}>Send</Button>
      </Group>
    </Stack>
  );
}
