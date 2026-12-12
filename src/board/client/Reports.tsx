// Board client: the Reports tab (run logs from team.jsonc `reports`: counts per status, failing tests, delete a run).
import { Badge, Button, Group, NativeSelect, Paper, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type BoardData, type RunCard } from "./api.ts";
import { act } from "./notify.ts";

export function Reports({ data }: { data: BoardData }) {
  const [picked, setPicked] = useState<string | null>(null);
  const report = data.reports.find((r) => r.id === picked) ?? data.reports[0];
  const runs = useQuery({
    queryKey: ["reports", report?.id],
    queryFn: async () => (await api<{ runs: RunCard[] }>("GET", `reports/${encodeURIComponent(report!.id)}`)).runs,
    enabled: !!report,
  });
  if (!report) return null;

  const remove = (uuid: string) => {
    if (!window.confirm("Delete this run from the report?")) return;
    void act(async () => {
      await api("POST", `reports/${encodeURIComponent(report.id)}/delete`, { uuid });
      return "run deleted";
    });
  };

  return (
    <Stack px="md" pb="md" gap="sm" style={{ flex: 1, overflow: "auto" }}>
      <Group py="xs">
        {data.reports.length > 1 ? (
          <NativeSelect
            size="xs"
            value={report.id}
            onChange={(e) => setPicked(e.currentTarget.value)}
            data={data.reports.map((r) => ({ value: r.id, label: r.title }))}
          />
        ) : (
          <Text fw={700}>{report.title}</Text>
        )}
      </Group>
      {runs.error && (
        <Text size="sm" c="red">
          {runs.error.message}
        </Text>
      )}
      {runs.data?.length === 0 && (
        <Text size="sm" c="dimmed">
          no runs yet
        </Text>
      )}
      {runs.data?.map((r) => (
        <Paper key={r.uuid} withBorder p="xs">
          <Group gap="xs">
            <Text fw={700}>{r.name}</Text>
            <Text size="xs" c="dimmed">
              {r.timestamp ? new Date(r.timestamp).toLocaleString() : ""}
            </Text>
            {Object.entries(r.counts)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([status, n]) => (
                <Badge
                  key={status}
                  size="sm"
                  color={status === "passed" ? "green" : status === "failed" || status === "broken" ? "red" : "gray"}
                  variant={status === "passed" || status === "failed" || status === "broken" ? "filled" : "light"}
                >
                  {status} {n}
                </Badge>
              ))}
            <span style={{ flex: 1 }} />
            <Button size="xs" variant="default" onClick={() => remove(r.uuid)}>
              Delete
            </Button>
          </Group>
          {r.failing.length > 0 && (
            <details>
              <summary>
                <Text span size="sm">
                  {r.failing.length} failing
                </Text>
              </summary>
              <ul>
                {r.failing.map((f, i) => (
                  <li key={i}>
                    <Text size="sm">{f}</Text>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Paper>
      ))}
    </Stack>
  );
}
