# omp-team reference

The full reference until the new docs are written. Start with the [README](../README.md).

## How it works

```mermaid
flowchart LR
  owner([owner]) --> board[Board 127.0.0.1]
  board --> hub
  subgraph hub [hub process, one per project]
    cfg[.agents/team.jsonc, hot-reloaded] --> engine[workflow engine]
    engine --> tracker[(tracker: reports/cards/status/id.json)]
    tracker --> router[wake router]
    router --> inbox[(durable role inbox)]
  end
  s1[omp: 🔁 AGENT#1] <-->|unix socket| hub
  s2[omp: 🕵️ REVIEW] <-->|unix socket| hub
  s3[omp: 📸 QA] <-->|unix socket| hub
```

- **Roles bound at launch**, not read from the tab title: `omp-team start review` (or `OMP_TEAM_ROLE=review omp`,
  or `/team role review`). The binding survives resume; the title is generated from it (`🕵️ REVIEW: …`).
  Roles may run several instances (`implementer#1..3`).
- **Card tools enforce the workflow**: `team_card_create / move / comment / checklist / update` check the per-role rules from
  config, stamp `by`/`at`/`note`, and write in the safe order. Direct writes into the card folder are blocked.
- **Role-addressed messaging**: `team_send { to: "review", verb: "REVIEW", text: "doc-links" }`. Delivered to the
  live session (starts a turn) or kept in the role's inbox until a session starts.
- **Wake router**: when a card reaches a status whose next owner is a role, or a comment pings a role, that role gets
  a `[cards]` turn. Changes back go to the same instance that handed the work off.
- **Live contract**: each session's system prompt gets the role's prompt file plus the rules rendered from config on
  every turn. Edit `team.jsonc` or a prompt and the next turn sees it — no restarts.
- **Environments**: services and tasks supervised by the hub (start/stop/restart/hold, per-role access, async `[env]`
  results). See [environments.md](environments.md).
- **Worktrees**: `worktree: true` gives each role instance a persistent git worktree. See
  [environments.md](environments.md#worktrees-and-rolesrworktree).
- **Board** for the owner: config-driven columns, drag to move (with a note), comments, assign, sessions, inbox,
  a group chat with the team, per-role prompts and contracts.

## Install

Needs [Bun](https://bun.sh) ≥ 1.4.4 in PATH (the hub runs under Bun) and omp ≥ 19.5.1.

```sh
git clone <this repo> ~/src/omp-team && cd ~/src/omp-team && bun install
omp plugin link ~/src/omp-team             # restart running omp sessions afterwards
alias omp-team="bun ~/src/omp-team/src/cli.ts"
```

## Set a project up

```sh
cd your-project
omp-team init            # wizard: preset, card folder, implementer count
omp-team doctor          # checks config, cards, prompts, .gitignore, hub, plugin
```

Or inside omp: `/team init`. Presets: `small` (director, implementer×2, review, qa), `solo` (implementer, review).
For a full product flow (design review → build → review → QA → acceptance → release, 8 roles, machine policy,
schedules), start from cloudflare-os-starter's `.agents/team.jsonc`.
The wizard writes `.agents/team.jsonc`, creates missing prompt files under `.agents/prompts/`, git-ignores `.team/`
(hub state) and checks an existing card tree.

## Run

```sh
omp-team start director       # one terminal per role; resumes the role's last session (--new: a fresh one)
omp-team start implementer    # again for implementer#2, #3 …
omp-team start review
omp-team board --open         # the owner's board (team console)
omp-team who                  # who is running, pending inbox per role
omp-team sessions             # the omp session each role instance resumes
omp-team locks                # resource locks: holders and waiters
omp-team schedules            # scheduled role runs: next fire, last outcome
```

Each role instance keeps **one omp session**: the hub records the session that last bound the slot, and `omp-team start`,
the board's Resume button and scheduled runs reopen it. A session already open in another omp process is never
opened twice. `omp-team sessions adopt qa <session-id>` makes an existing session the role's.

The hub starts with the first session and keeps running; `omp-team hub stop|restart|status` controls it.
`omp-team service install` runs it as a systemd user service instead, so schedules fire with no session open
(`loginctl enable-linger` for runs while logged out).

**Schedules** (`schedules` in the config) fire on a cron in local time. Each fire arrives as a wake-up envelope in a
session of the role, like card hand-offs. With no live session, `whenStopped: "start"` (default) opens the role's own
session in tmux like the board's Start, and `"skip"` records a skipped run. Each run shows queued → taken by → done on the
Schedules page and in `omp-team schedules`. One run per schedule at a time; a fire missed while no hub ran runs once
later (`catchUp`).

A card wake, a comment ping or a `team_send` does not start a stopped session unless the role has `whenStopped: "start"`:
then the hub opens the addressed instance (`role#2`), or the role's first free slot, in tmux like the board's Start, once
per slot while it starts. `"queue"` deliveries (verify-on-next-run) never start one. A failed start leaves
the item in the inbox and notifies you; the Team page marks such roles "on wake", and their contract says "starts on
wake". So a team can schedule only the first role of a flow and let the workflow bring the others up.

**Context limits.** When an idle role receives work, omp checks its own compaction settings before the turn.
The idle threshold and the regular token limit are separate. A pending `Shake · 64k` shows the method and target,
not the trigger threshold. Work arriving together starts one automated turn, attributed as a user turn for the
transcript and provider billing. Sender labels still identify the source; this grants no owner permissions.
Queue-only updates wait for the next turn. Incoming team messages don't dismiss an open question.

**Answer a role's question.** Open the **Waiting on you** bell on any page, or select a waiting role in Team or
Town and open **Session**. Submit there or in omp; the first answer resumes the same tool call. Use the terminal
for pictures. Closing the pane leaves the question open. **Cancel ask** ends the current turn. The normal omp
timeout still applies. The board shows only live questions from bound interactive sessions, not subagents.
A role waiting for you stays busy but doesn't generate a stuck notice while the question is open.

**Notifications** (`notify`) reach you on the desktop (`notify-send`) and/or through your own command when an agent
comments on a card with `owner` in `to`, when a scheduled run is skipped or its session closes mid-run, when a start on wake fails, and (with `stuckMinutes`) when a
session stays busy too long. The board's activity rail lists the recent ones.

In a session: `/team` (status), `/team role <role>`, `/team unbind`, `/team who`, `/team board`.

The board is an operations console that updates live: a top bar of pages, a ⌘K palette (jump to any card or page,
start sessions, run env actions and schedules), an activity rail (what happened, grouped by card or environment, with
filters for cards, environments and what needs you), light/dark themes, and URLs for every page, selection and open
log. Pages:
- **Cards**: a list grouped by status, next role or assignee, with the properties you choose under Display; a Filter
  menu (status, next role, assignee, prefix, waiting on you); a detail pane with comments, history and field edits.
  A card with an undecided or unfinished checklist item shows its checklist under its row, to tick there (Display:
  `checklist`).
- **Board**: the same cards as a kanban; drag a card to another column to move it.
- **Workflow**: the statuses and allowed moves as a graph with the crew on it: each agent on the status of its card,
  per-status "waits on" counts, recent moves animated, a lobby for agents with no card.
- **Team**: a group chat of you and all agents, with the crew on its left. The chat is read from the sessions' own
  history: one message per turn, which opens to the turn's earlier messages and the files it edited. It also shows
  messages between agents and their questions to you. Older messages load as you scroll up. Tag agents with `@` to
  choose who gets a message; without a tag it goes to the last recipients. Select an agent for its session, inbox,
  prompt (edit `.agents/prompts/*.md`; a save reaches each role on its next turn) and contract (what its session is
  told). **Locks** lists the resource locks.
- **Town**: the crew as an isometric office: a room per active board column, a desk per waiting card, home desks,
  a lounge for idle agents and beds for stopped ones; envelopes fly to recipients. Click a character for its pane.
- **Environments**: each copy's services, tasks and operations, with in-line progress, a service graph and live logs.
- **Schedules**: next and last runs, Run now.
- **Reports**: run logs and report folders from `reports`.

**Pause and Play.** Pause ends the agent's turn and holds its messages in the inbox; the session process stays open.
Play delivers them and tells the agent to continue. Use it also after an error or a rate limit. On a working agent,
Play interrupts the turn, then continues it. On a closed session, Play opens `omp` bound to the role in tmux session
`board.tmuxSession` (default `team`).

`OMP_TEAM_BOARD_DEV=1` in the hub's environment serves the board unminified and rebuilds it after a client file changes.

## Machine policy and locks

The hub checks every bash call from a session in a team root against `policy`:
- **Blocked:** a role that may not run the command gets the rule's `reason`, and the command never runs.
- **Locked:** a command matching a rule with `lock` is rewritten to run under `omp-team lock <resource> -- …`. It waits while another command holds the resource, prints who holds it, and gives up after 30 min with exit code 75. Waiting commands run in the order they arrived.

Sessions bound to no role (yours) are never blocked under `ownerPolicy: "allow"`, but they still queue on locks.

Humans can take a lock by hand: `omp-team lock machine-heavy -- pnpm build`. When the hub is unreachable for 1 s, commands run unchecked and the session shows a warning.

## Agent tools

| tool | does |
|---|---|
| `team_card_create` | file a card (`<PREFIX>-NNNN` assigned; status checked against the role's `create` rules) |
| `team_card_move` | change status with a note; checked against `transitions`; optional `expectAt` for optimistic concurrency |
| `team_card_comment` | append to the thread; `to` pings roles (`role`, `role#N`, `owner`) |
| `team_card_checklist` | add checklist items, mark ticked ones done; what is to implement is the owner's tick (`checklist` below) |
| `team_card_update` | edit fields; `assignee` by assigners/filer/owner, other fields by the filer |
| `team_card_get` / `team_card_list` | read; `get` prints the last 3 comments in full and older ones shortened (`comments: "all"` for everything) |
| `team_queue` | cards waiting on me + undelivered messages |
| `team_send` | message a role or instance, optional typed `verb` |
| `team_who` | live sessions and idle roles |

## Config (`.agents/team.jsonc`)

Editor completion: `"$schema": "file:///<plugin dir>/schema/team.schema.json"` as the first key. The file is generated
from `src/config/schema.ts`; after changing that, run `bun run schema`.

| key | meaning |
|---|---|
| `tracker` | `{ "kind": "fs", "dir": "reports/cards" }` — one JSON file per card at `<dir>/<status>/<id>.json`; the folder is the status |
| `stateDir` | hub state (inbox, acks, router snapshot, roster, schedule state, run logs, log, pid); default `.team` |
| `roles` | `name → { tag, emoji, prompt?, maxInstances?, description?, worktree?, model?, effort?, whenStopped? }`; `owner` is reserved for the human. `model` and `effort` (`off`…`max`) apply to every session of the role: at launch, and live in running sessions when they change (the board's role pane sets them). `model` is an omp model role (`@slow`, `@default`, a custom role; sessions launch with `--model @slow`), so omp resolves its model, its effort (unless `effort` is set) and its retry fallback chain; a fixed `provider/id` as `omp models` lists it also works, without role fallbacks. `whenStopped` (`"start"` \| `"queue"`, default `"queue"`): `"start"` opens a session when a wake, message or ping arrives with none live to take it |
| `roles.<r>.seed` | `{ prompt, files }`, root-relative; needs `checklist`. One context per card: the hub hands the role its cards one by one, and a context that has worked its cards is replaced before the next one. A session idle for 30 minutes on a card it left unchanged gets the next one in a new context, and is not handed the first again until that card changes; other instances may take it. A new context forks the role's seed: a small saved session (`<stateDir>/seeds/`) in which the role's model has read `files` and answered `prompt`. It is rebuilt when the model, the prompt or a file changes; when that fails the session starts without it and the owner is told. `roles.<r>.cards` (1–5, default 1): cards one context may work. With `whenStopped: "start"` a waiting card opens a session; one you stopped stays closed until another card comes (pause the slot to keep it closed) |
| `checklist` | `{ doing, waits, done, proposals, reviewers, frozen }`: each card carries items with two ticks, *to implement* and *done*. Items filed before the card enters `doing` are ticked at once, except those of `proposals` roles; items added later wait for the owner's tick, except those of `reviewers`. Entering `doing` needs a ticked unfinished item, entering a `done` status needs all ticked items done. In a `waits` status (listed in pick-up order) a card with nothing ticked left waits for the owner and wakes nobody. After the start only the owner edits the `frozen` fields |
| `handbook` | root-relative markdown file every role's contract includes after its own prompt: the team's shared process (conventions, flow) that the config cannot express |
| `prefixes` | card id prefix → filing role |
| `statuses` | ordered `{ id, description }` |
| `transitions` | `{ by: [roles], from: [statuses] \| "*", to: [statuses] \| "*", when? }` — who may move what |
| `create` | `{ by, status: [statuses], when? }` — who may file cards in which status |
| `nextOwner` | first match wins: `{ status, when?, role: <role> \| "$assignee" \| "$filer", delivery?: "wake" \| "queue" }` |
| `assigners` | roles that may set `assignee` on any card |
| `dependsOn` | `{ clearedAt: [statuses] }`: a card whose `dependsOn` field (card ids) names a card not in one of these statuses waits. Its next role gets no wake-up and no `team_queue` entry until the last one clears, then is woken (`dependency cleared: <ids>`); the board shows `after <ids> →`. Ids must exist when set |
| `verbs` | `VERB → { to?, from?, args?, description? }` for `team_send` |
| `board` | `{ tmuxSession?, columns?: [{ id, label, statuses: [status \| { status, when }], drop?: [{ status, when? }] }] }` |
| `resources` | `name → { capacity? (1), scope?: "machine" (every team on this PC, default) \| "root", description? }` |
| `environments` | `id → { description?, url?, copies?, cwd?, env?, services, tasks?, access?, holdMinutes? }`: supervised services and tasks, see [environments.md](environments.md) |
| `worktrees` | `{ dir?, base?, setup?, setupWhen?, setupLock? }`; `roles.<r>.worktree: true` enables a worktree per instance, see [environments.md](environments.md) |
| `policy` | first match per command segment: `{ match: regex, unless?: regex, allow?: [roles] ([] = nobody), mainOnly?, lock?: resource, description?, reason? }` |
| `ownerPolicy` | `"allow"` (default: unbound sessions are never blocked) or `"enforce"` (rules apply to them as role `owner`) |
| `reports` | `id → { title, kind: "allure-history", file }` (JSONL Allure run logs: counts and failing tests per run) or `{ title, kind: "files", dir, glob? ("**/*") }` (a folder of reports, newest first: markdown rendered, JSON pretty-printed, logs as text with the last 512 KiB of big ones, images inline), shown on the Reports tab |
| `schedules` | `id → { role, cron: "min hour day month weekday", prompt, whenStopped? ("start" \| "skip", default "start"), catchUp? (true), enabled? (true) }` |
| `notify` | `{ desktop? (true), command? (env OMP_TEAM_NOTICE_KIND/_TITLE/_TEXT), stuckMinutes? }` |

`when` conditions (all keys must hold): `flow` (string, or `null` = no flow), `prefix: [..]`, `own` (the acting role
filed the card), `assignedToMe`, `assignee: [roles | null]` (`null` = unassigned).

The owner (board) may do anything. Card files gain `actors` (last instance of each role that set a status) and
comments of multi-instance roles carry `byInstance`; other tools ignore unknown fields.

`omp-team contract <role>` prints exactly what a role's session is told.

## Develop

```sh
bun run check    # tsc
```

Deferred work: [followups](followups/README.md) (packaging, Trello/Jira,
board leftovers, hardening).
