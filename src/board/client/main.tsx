// The owner's board (team console): a React + Mantine app served by the hub on 127.0.0.1 (src/hub/main.ts bundles
// it through an HTML import). Data comes from the hub's /api routes, kept live by its change feed.
import "@mantine/core/styles.css";
import "@mantine/notifications/styles.css";
import { createTheme, MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { queryClient } from "./api.ts";
import { App } from "./App.tsx";

const theme = createTheme({ defaultRadius: "sm", components: { Badge: { defaultProps: { tt: "none" } } } });

createRoot(document.getElementById("root")!).render(
  <MantineProvider theme={theme} defaultColorScheme="auto">
    <Notifications position="top-right" />
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </MantineProvider>,
);
