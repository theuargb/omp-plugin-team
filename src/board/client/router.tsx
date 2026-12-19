// Board client: routes. Each view is a parent route rendering its list and, when the child param is set, its detail
// pane (the child routes render nothing; views read the param with useParams({ strict: false })).
import { createRootRoute, createRoute, createRouter, redirect, retainSearchParams, stripSearchParams } from "@tanstack/react-router";
import { z } from "zod";
import { ALL, useSelection } from "./project.ts";
import { AppShell } from "./shell/AppShell.tsx";
import {
  cardsDefaults,
  cardsSearch,
  contractsDefaults,
  contractsSearch,
  envsDefaults,
  envsSearch,
  promptsDefaults,
  promptsSearch,
  teamDefaults,
  teamPageDefaults,
  teamPageSearch,
  teamSearch,
} from "./search.ts";
import { AllCards } from "./views/cards/AllCards.tsx";
import { BoardPage, CardsPage } from "./views/cards/CardsView.tsx";
import { ContractsView } from "./views/contracts/ContractsView.tsx";
import { EnvsView } from "./views/envs/EnvsView.tsx";
import { PromptsView } from "./views/prompts/PromptsView.tsx";
import { ReportsView } from "./views/reports/ReportsView.tsx";
import { SchedulesView } from "./views/schedules/SchedulesView.tsx";
import { AllTeam } from "./views/team/AllTeam.tsx";
import { AllTowns } from "./views/team/AllTowns.tsx";
import { TeamView } from "./views/team/TeamView.tsx";
import { TownView } from "./views/team/TownView.tsx";

const Nothing = () => null;

// Pages with an All-projects overview render it while the selection is "all" (two component types, so hooks never
// change order).
function byScope(Page: () => React.ReactNode, AllPage: () => React.ReactNode) {
  return function Scoped() {
    return useSelection() === ALL ? <AllPage /> : <Page />;
  };
}

// `project` (an id or "all") rides along on every navigation.
const rootRoute = createRootRoute({
  component: AppShell,
  validateSearch: z.object({ project: z.string().optional().catch(undefined) }),
  search: { middlewares: [retainSearchParams(["project"])] },
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/cards" });
  },
});

// Cards, Board and Team share the card filters; Team and Town share the crew slot search.
const cardsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/cards",
  validateSearch: cardsSearch,
  search: { middlewares: [stripSearchParams(cardsDefaults)] },
  component: byScope(CardsPage, AllCards),
});
const cardRoute = createRoute({ getParentRoute: () => cardsRoute, path: "$cardId", component: Nothing });
const boardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/board",
  validateSearch: cardsSearch,
  search: { middlewares: [stripSearchParams(cardsDefaults)] },
  component: BoardPage,
});
const boardCardRoute = createRoute({ getParentRoute: () => boardRoute, path: "$cardId", component: Nothing });

const teamRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/team",
  validateSearch: teamPageSearch,
  search: { middlewares: [stripSearchParams(teamPageDefaults)] },
  component: byScope(TeamView, AllTeam),
});
const roleRoute = createRoute({ getParentRoute: () => teamRoute, path: "$role", component: Nothing });
const townRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/town",
  validateSearch: teamSearch,
  search: { middlewares: [stripSearchParams(teamDefaults)] },
  component: byScope(TownView, AllTowns),
});
const townRoleRoute = createRoute({ getParentRoute: () => townRoute, path: "$role", component: Nothing });

const envsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/envs",
  validateSearch: envsSearch,
  search: { middlewares: [stripSearchParams(envsDefaults)] },
  component: EnvsView,
});
const copyRoute = createRoute({ getParentRoute: () => envsRoute, path: "$copy", component: Nothing });

const schedulesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/schedules",
  component: SchedulesView,
});
const scheduleRoute = createRoute({ getParentRoute: () => schedulesRoute, path: "$id", component: Nothing });

const promptsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/prompts",
  validateSearch: promptsSearch,
  search: { middlewares: [stripSearchParams(promptsDefaults)] },
  component: PromptsView,
});

const contractsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/contracts",
  validateSearch: contractsSearch,
  search: { middlewares: [stripSearchParams(contractsDefaults)] },
  component: ContractsView,
});
const contractRoute = createRoute({ getParentRoute: () => contractsRoute, path: "$role", component: Nothing });

const reportsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/reports", component: ReportsView });
const reportRoute = createRoute({ getParentRoute: () => reportsRoute, path: "$id", component: Nothing });

const routeTree = rootRoute.addChildren([
  indexRoute,
  cardsRoute.addChildren([cardRoute]),
  boardRoute.addChildren([boardCardRoute]),
  teamRoute.addChildren([roleRoute]),
  townRoute.addChildren([townRoleRoute]),
  envsRoute.addChildren([copyRoute]),
  schedulesRoute.addChildren([scheduleRoute]),
  promptsRoute,
  contractsRoute.addChildren([contractRoute]),
  reportsRoute.addChildren([reportRoute]),
]);

export const router = createRouter({ routeTree, defaultPreload: false });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
