// Board client: the Contracts tab (what each role's session is told).
import { Code, SegmentedControl, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type BoardData } from "./api.ts";
import { wrap } from "./format.ts";

export function Contracts({ data }: { data: BoardData }) {
  const [picked, setPicked] = useState<string | null>(null);
  const role = data.roles.find((r) => r.name === picked)?.name ?? data.roles[0]?.name;
  const contract = useQuery({
    queryKey: ["contract", role],
    queryFn: () => api<string>("GET", `contract/${encodeURIComponent(role!)}`),
    enabled: !!role,
  });
  if (!role) return null;
  return (
    <Stack px="md" pb="md" pt="xs" gap="sm" style={{ flex: 1, overflow: "auto" }}>
      <SegmentedControl
        size="xs"
        style={{ alignSelf: "flex-start", flexShrink: 0 }}
        value={role}
        onChange={setPicked}
        data={data.roles.map((r) => ({ value: r.name, label: `${r.emoji} ${r.tag}` }))}
      />
      {contract.error ? (
        <Text size="sm" c="red">
          {contract.error.message}
        </Text>
      ) : (
        <Code block style={wrap}>
          {contract.data ?? ""}
        </Code>
      )}
    </Stack>
  );
}
