# Follow-ups (deferred from v1)

v1 ships: config, fs tracker, workflow engine, hub (sessions, durable inbox, wake router), omp extension (role
binding, `team_*` tools, contract injection, tracker write guard), setup wizard, board, CLI. These are the parts we
decided to build later, one file each, in suggested order:

v1.1 shipped machine policy + resource locks and board v2 (live feed, card history, filters, prompt editor, reports,
start sessions in tmux).

v1.2 shipped persistent role sessions (roster, resume), the hub as a systemd user service, scheduled role runs and
owner notifications. cloudflare-os-starter runs on the plugin (its hooks, heavy wrapper, agents-ui board and systemd
timers are gone).

| # | file | what | depends on |
|---|---|---|---|
| 1 | [packaging.md](packaging.md) | publish to npm, bundle the hub (no bun requirement), versioned config migrations | — |
| 2 | [trackers.md](trackers.md) | Trello and Jira as the tracker backend (source of truth); the board becomes the team console beside them | — |
| 3 | [environments.md](environments.md) | environment adapters: host, docker-compose, qemu, Coolify (the "stand") | locks (shipped) |
| 4 | [board-v2.md](board-v2.md) | board leftovers: auth for non-loopback access, more report kinds, stopping sessions | — |
| 5 | [hardening.md](hardening.md) | known limits: one hub per root, socket auth, guard and policy heuristics, log growth | — |
