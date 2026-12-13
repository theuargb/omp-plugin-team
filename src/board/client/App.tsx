// Board client: header (tabs, live indicator), config/tracker problems, the selected tab.
import { Alert, Badge, Box, Group, Loader, Stack, Tabs, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type BoardData } from "./api.ts";
import { Cards } from "./Cards.tsx";
import { Contracts } from "./Contracts.tsx";
import { useLiveFeed } from "./live.ts";
import { Prompts } from "./Prompts.tsx";
import { Reports } from "./Reports.tsx";
import { Environments } from "./Environments.tsx";
import { Team } from "./Team.tsx";

export function App() {
  const board = useQuery({ queryKey: ["board"], queryFn: () => api<BoardData>("GET", "board") });
  const live = useLiveFeed();
  const [tab, setTab] = useState("cards");
  const data = board.data;
  const tabs: [string, string][] = [
    ["cards", "Cards"],
    ["team", "Team"],
    ...(data?.environments?.length ? ([["envs", "Environments"]] as [string, string][]) : []),
    ["prompts", "Prompts"],
    ...(data?.reports.length ? ([["reports", "Reports"]] as [string, string][]) : []),
    ["contracts", "Contracts"],
  ];
  const current = tabs.some(([name]) => name === tab) ? tab : "cards";
  const problems = [data?.configError && `config: ${data.configError}`, data?.trackerError && `tracker: ${data.trackerError}`];
  if (board.error) problems.unshift(board.error.message);

  return (
    <Stack h="100vh" gap={0}>
      <Group px="md" py={6} gap="md" style={{ borderBottom: "1px solid var(--mantine-color-default-border)" }}>
        <Text fw={700}>omp-team</Text>
        <Tabs value={current} onChange={(value) => value && setTab(value)} variant="pills">
          <Tabs.List>
            {tabs.map(([name, label]) => (
              <Tabs.Tab key={name} value={name}>
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs>
        <Badge variant="dot" color={live ? "green" : "gray"}>
          {live ? "live" : "reconnecting…"}
        </Badge>
      </Group>
      {problems.filter(Boolean).map((text) => (
        <Alert key={String(text)} color="red" mx="md" mt="xs" p="xs">
          {text}
        </Alert>
      ))}
      <Box style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        {!data ? (
          board.isPending && <Loader m="md" />
        ) : current === "team" ? (
          <Team data={data} />
        ) : current === "envs" ? (
          <Environments data={data} />
        ) : current === "prompts" ? (
          <Prompts />
        ) : current === "reports" ? (
          <Reports data={data} />
        ) : current === "contracts" ? (
          <Contracts data={data} />
        ) : (
          <Cards data={data} />
        )}
      </Box>
    </Stack>
  );
}
