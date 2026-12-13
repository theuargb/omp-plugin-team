// Board client: the Environments tab (one row per environment copy: services, source, hold, queue, actions, logs).
import { Badge, Button, Code, Group, Modal, NativeSelect, Stack, Table, Text, Title } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type BoardData, type EnvActionResponse, type EnvView } from "./api.ts";
import { localWhen, wrap } from "./format.ts";
import { act } from "./notify.ts";

const PHASE_COLOR: Record<string, string> = { running: "green", starting: "yellow", stopping: "orange", failed: "red", stopped: "gray" };

const hhmm = (v: string) => localWhen(v);

export function Environments({ data }: { data: BoardData }) {
  const envs = data.environments;
  const [logsFor, setLogsFor] = useState<EnvView | null>(null);
  return (
    <Stack px="md" pb="md" pt="xs" gap="lg" style={{ flex: 1, overflow: "auto" }}>
      <Table>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>copy</Table.Th>
            <Table.Th>services</Table.Th>
            <Table.Th>url</Table.Th>
            <Table.Th>source</Table.Th>
            <Table.Th>hold</Table.Th>
            <Table.Th>queue</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {envs.map((e) => (
            <Row key={e.copy} env={e} onLogs={() => setLogsFor(e)} />
          ))}
        </Table.Tbody>
      </Table>
      {envs.some((e) => e.recent.length) && (
        <div>
          <Title order={5} mb={6}>
            Recent operations
          </Title>
          <Table>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>at</Table.Th>
                <Table.Th>copy</Table.Th>
                <Table.Th>action</Table.Th>
                <Table.Th>by</Table.Th>
                <Table.Th>state</Table.Th>
                <Table.Th>result</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {envs
                .flatMap((e) => e.recent.map((r) => ({ copy: e.copy, ...r })))
                .sort((a, b) => b.at.localeCompare(a.at))
                .map((r, i) => (
                  <Table.Tr key={i}>
                    <Table.Td>{localWhen(r.at)}</Table.Td>
                    <Table.Td>{r.copy}</Table.Td>
                    <Table.Td>
                      {r.action}
                      {r.target ? ` ${r.target}` : ""}
                    </Table.Td>
                    <Table.Td>{r.by.join(", ")}</Table.Td>
                    <Table.Td>
                      <Badge size="sm" variant="light" color={r.state === "failed" ? "red" : r.state === "done" ? "green" : "gray"}>
                        {r.state}
                      </Badge>
                    </Table.Td>
                    <Table.Td>{r.result.split("\n")[0]}</Table.Td>
                  </Table.Tr>
                ))}
            </Table.Tbody>
          </Table>
        </div>
      )}
      {logsFor && <LogsModal env={envs.find((e) => e.copy === logsFor.copy) ?? logsFor} onClose={() => setLogsFor(null)} />}
    </Stack>
  );
}

function post(env: string, body: Record<string, unknown>): Promise<boolean> {
  return act(async () => (await api<EnvActionResponse>("POST", "env/action", { env, wait: 0, ...body })).text);
}

function Row({ env: e, onLogs }: { env: EnvView; onLogs: () => void }) {
  const [task, setTask] = useState("");
  const picked = e.tasks.some((t) => t.name === task) ? task : (e.tasks[0]?.name ?? "");
  return (
    <Table.Tr>
      <Table.Td>
        <b>{e.copy}</b>
        {e.description && (
          <Text size="xs" c="dimmed">
            {e.description}
          </Text>
        )}
      </Table.Td>
      <Table.Td>
        <Group gap={4}>
          {e.services.map((s) => (
            <Badge key={s.name} size="sm" color={PHASE_COLOR[s.phase] ?? "gray"} title={s.detail}>
              {s.name} {s.phase}
            </Badge>
          ))}
        </Group>
      </Table.Td>
      <Table.Td>
        {e.url && /^https?:/.test(e.url) ? (
          <a href={e.url} target="_blank" rel="noreferrer">
            {e.url}
          </a>
        ) : (
          (e.url ?? "")
        )}
      </Table.Td>
      <Table.Td>{e.source ? `${e.source.label} @ ${e.source.commit}${e.source.dirty ? "+dirty" : ""}` : ""}</Table.Td>
      <Table.Td>
        {e.hold && (
          <Group gap={6} wrap="nowrap">
            <Text size="xs">
              {e.hold.by}: {e.hold.reason}, until {hhmm(e.hold.until)}
            </Text>
            <Button size="compact-xs" variant="default" onClick={() => void post(e.copy, { action: "release" })}>
              Release
            </Button>
          </Group>
        )}
      </Table.Td>
      <Table.Td title={e.queue.map((q) => `${q.action}${q.target ? ` ${q.target}` : ""} from ${q.from} by ${q.by.join(", ")} (${q.state})`).join("\n")}>
        {e.queue.length || ""}
      </Table.Td>
      <Table.Td>
        <Group gap={4} wrap="nowrap">
          <Button size="xs" onClick={() => void post(e.copy, { action: "start" })}>
            Start
          </Button>
          <Button size="xs" variant="default" onClick={() => void post(e.copy, { action: "restart" })}>
            Restart
          </Button>
          <Button size="xs" variant="default" onClick={() => void post(e.copy, { action: "stop" })}>
            Stop
          </Button>
          {e.tasks.length > 0 && (
            <>
              <NativeSelect size="xs" value={picked} onChange={(ev) => setTask(ev.currentTarget.value)} data={e.tasks.map((t) => t.name)} />
              <Button size="xs" variant="default" onClick={() => void post(e.copy, { action: "run", task: picked })}>
                Run
              </Button>
            </>
          )}
          <Button size="xs" variant="default" onClick={onLogs}>
            Logs
          </Button>
        </Group>
      </Table.Td>
    </Table.Tr>
  );
}

function LogsModal({ env, onClose }: { env: EnvView; onClose: () => void }) {
  const targets = [...env.services.map((s) => `service:${s.name}`), ...env.tasks.map((t) => `task:${t.name}`)];
  const [target, setTarget] = useState(targets[0] ?? "");
  const [kind, name] = target.split(":");
  const logs = useQuery({
    queryKey: ["envlogs", env.copy, target],
    queryFn: () => api<{ file: string; text: string }>("GET", `env/logs?copy=${encodeURIComponent(env.copy)}&${kind}=${encodeURIComponent(name ?? "")}&lines=200`),
    enabled: !!target,
    refetchInterval: 3000,
  });
  return (
    <Modal opened onClose={onClose} title={`${env.copy} · logs`} size="xl">
      <NativeSelect mb="xs" size="xs" value={target} onChange={(ev) => setTarget(ev.currentTarget.value)} data={targets.map((t) => ({ value: t, label: t.replace(":", " ") }))} />
      <Code block style={wrap}>
        {logs.error ? logs.error.message : logs.data ? logs.data.text || "(empty)" : "loading…"}
      </Code>
    </Modal>
  );
}
