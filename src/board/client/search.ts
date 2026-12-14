// Board client: URL search params per view (validated, with defaults; defaults are stripped from the URL).
import { z } from "zod";

const str = z.string().default("").catch("");

/** Shared by the Cards, Board and Workflow pages (the filters carry over between them; `group` is the list's). */
export const cardsDefaults = { group: "status", q: "", prefix: "", waits: "", next: "", assignee: "", status: "" } as const;
export const cardsSearch = z.object({
  group: z.enum(["status", "next", "assignee", "none"]).default("status").catch("status"),
  q: str,
  prefix: str,
  waits: str,
  next: str,
  assignee: str,
  status: str,
});
export type CardsSearch = z.output<typeof cardsSearch>;

/** Shared by the Team and Town pages. */
export const teamDefaults = { i: 1, tab: "session" } as const;
export const teamSearch = z.object({
  i: z.coerce.number().int().min(1).default(1).catch(1),
  tab: z.enum(["session", "inbox", "message", "contract"]).default("session").catch("session"),
});
export type TeamSearch = z.output<typeof teamSearch>;

/** The Team page: the workflow graph keeps the card filters, plus the role pane's slot and tab. */
export const teamPageDefaults = { ...cardsDefaults, ...teamDefaults } as const;
export const teamPageSearch = cardsSearch.extend(teamSearch.shape);
export type TeamPageSearch = z.output<typeof teamPageSearch>;

export const envsDefaults = { tab: "services", log: "" } as const;
export const envsSearch = z.object({
  tab: z.enum(["services", "canvas", "tasks", "ops"]).default("services").catch("services"),
  /** `app` = service app; `task:seed` = task seed. */
  log: str,
});
export type EnvsSearch = z.output<typeof envsSearch>;

export const promptsDefaults = { path: "" } as const;
export const promptsSearch = z.object({ path: str });

export const contractsDefaults = { raw: false } as const;
export const contractsSearch = z.object({ raw: z.boolean().default(false).catch(false) });
