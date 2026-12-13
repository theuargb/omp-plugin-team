// The owner's board (team console): a React app on shadcn/ui served by the hub on 127.0.0.1 (src/hub/board-bundle.ts
// builds it). Data comes from the hub's /api routes, kept live by its change feed.
import "./styles.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { queryClient } from "./api.ts";
import { router } from "./router.tsx";

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <Toaster>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </Toaster>
  </QueryClientProvider>,
);
