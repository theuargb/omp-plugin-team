// Board client: routes. Each view is a parent route rendering its list and, when the child param is set, its detail
// pane (the child routes render nothing; views read the param with useParams({ strict: false })).
import { createRootRoute, createRoute, createRouter, redirect, stripSearchParams } from "@tanstack/react-router";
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
  schedulesDefaults,
  schedulesSearch,
  teamDefaults,
  teamSearch,
} from "./search.ts";
import { BoardPage, CardsPage, WorkflowPage } from "./views/cards/CardsView.tsx";
import { ContractsView } from "./views/contracts/ContractsView.tsx";
import { EnvsView } from "./views/envs/EnvsView.tsx";
import { PromptsView } from "./views/prompts/PromptsView.tsx";
import { ReportsView } from "./views/reports/ReportsView.tsx";
import { SchedulesView } from "./views/schedules/SchedulesView.tsx";
import { TeamView } from "./views/team/TeamView.tsx";
import { TownView } from "./views/team/TownView.tsx";

const Nothing = () => null;

const rootRoute = createRootRoute({ component: AppShell });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/cards" });
  },
});

// Cards, Board and Workflow share the card filters; Team (roster) and Town share the crew search.
const cardsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/cards",
  validateSearch: cardsSearch,
  search: { middlewares: [stripSearchParams(cardsDefaults)] },
  component: CardsPage,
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
const workflowRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/workflow",
  validateSearch: cardsSearch,
  search: { middlewares: [stripSearchParams(cardsDefaults)] },
  component: WorkflowPage,
});

const teamRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/team",
  validateSearch: teamSearch,
  search: { middlewares: [stripSearchParams(teamDefaults)] },
  component: TeamView,
});
const roleRoute = createRoute({ getParentRoute: () => teamRoute, path: "$role", component: Nothing });
const townRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/town",
  validateSearch: teamSearch,
  search: { middlewares: [stripSearchParams(teamDefaults)] },
  component: TownView,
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
  validateSearch: schedulesSearch,
  search: { middlewares: [stripSearchParams(schedulesDefaults)] },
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
  workflowRoute,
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
