# Trello and Jira trackers

Owner decision: the tracker backend is the single source of truth (no local mirror). v1's `Tracker` port
(`src/tracker/types.ts`) is what each backend implements.

## Mapping
| card | Trello | Jira |
|---|---|---|
| status | list (one per status, or a custom field when lists are columns) | issue status (workflow must contain every configured status) |
| id `<PREFIX>-NNNN` | custom field "team id" + card title prefix | issue key per prefix project, or a label + custom field |
| by / at / note / actors | custom fields (text) or a pinned machine comment holding JSON | custom fields |
| assignee (role) | label `role:<name>` | custom field "team role" (not the Jira user) |
| comments `{by,to,text}` | comments, body prefixed `[by → to]` | comments, same prefix |
| source fields | card description as fenced JSON | description / custom fields |

## Hard parts
- **Atomic move**: Trello/Jira cannot move and set fields atomically. Order: write by/at/note first, then move (same
  guarantee the fs tracker gives). Router reads both; a half-done write is detected by `at` mismatch and retried.
- **Change detection**: webhooks into the hub (needs a reachable URL: Cloudflare tunnel, or polling fallback every
  30 s with `since`). `scan()` becomes "last webhook/poll cursor".
- **Rate limits**: Trello 100 req/10 s per token; all reads go through the hub with a short TTL cache; agents never
  call the API.
- **Jira workflow conflicts**: `omp-team doctor` checks every configured transition is possible in the Jira workflow.
- **Owner drags in Trello/Jira**: arrive as moves with `by: owner` — validated? No: the owner may do anything; the
  router just routes them.
- Secrets: `tokenEnv` names; never in team.jsonc.

## Config
```jsonc
"tracker": { "kind": "trello", "board": "<id>", "keyEnv": "TRELLO_KEY", "tokenEnv": "TRELLO_TOKEN" }
"tracker": { "kind": "jira", "site": "https://x.atlassian.net", "projects": { "T": "TEAM", "R": "REV" }, "tokenEnv": "JIRA_TOKEN" }
```

## Board with an external tracker
Decided (v1.1): the board is the **team console**: Team, Locks, Prompts, Reports and Contracts work the same with any
tracker.
- With `tracker.kind` ≠ `fs`, the Cards tab becomes a read-only list of cards waiting on roles or the owner, each
  linking to its Trello/Jira card. Trello/Jira is where cards are dragged and edited.
- Those edits reach the hub by **polling every 30 s** (`since` cursor; no webhooks in the first version) and are
  routed as owner moves. They show in card history as `external`.

## Also
- `omp-team tracker migrate --to trello` copies an fs tree into a board (one-way, idempotent by team id).
- Contract test shared by all trackers (create, move ordering, nextId, comment append, broken-store errors).
