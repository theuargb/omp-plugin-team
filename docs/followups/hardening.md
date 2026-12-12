# Known v1 limits

- **One hub per team root**, discovered by socket path hash. Two checkouts (worktrees) of one repo are two teams;
  a shared team across worktrees needs `OMP_TEAM_CONFIG` pointing at one config (works) plus a shared tracker dir.
- **Socket auth**: unix socket mode 0600 (same user). Any process of the user can impersonate a session by
  registering with any role. Acceptable for a single-user workstation; multi-user needs per-session tokens bound at
  launch.
- **Tracker guard is heuristic**: blocks `write`/`edit`/`ast_edit` into the tracker dir and bash commands that name it
  with `mv|cp|rm|tee|truncate|sed -i|perl -i` or a redirect. Scripts in files, `python -c`, `cd reports && mv …`
  get through. The router still routes such edits (safety net), but by/at/note are not enforced for them.
- **Subagent binding**: subagents inherit the binding of a bound session in the same process; a process hosting
  several bound sessions (rare) cannot tell which parent a subagent belongs to.
- **Inbox growth**: `inbox.jsonl` compacts at hub start when over 5000 lines; a long-running hub never compacts.
- **Machine policy is heuristic**:
  - commands are split on `&&`, `||`, `;`, `|` and newlines without regard to quotes;
  - `bash -c "…"`, scripts and aliases hide what they run;
  - `!cmd` typed by the user is not policed;
  - when the hub does not answer within 1 s, commands run unchecked (fail-open, with a warning).
- **Lock holders** are identified by pid; a reused pid can keep a dead holder's slot alive until that process exits.
- **events.jsonl** (card history) never compacts.
- **Router snapshot** keys on `status@at@assignee`; edits of other fields do not wake anyone (by design).
- **Headless scheduled runs bind to their role** like any session: while one runs, the role counts as live, so card
  wake-ups and messages for the role are delivered into that run, and another schedule of the role is delivered to it.
- **Stopping the hub** while role sessions run is undone at once: sessions restart it (through systemd when the
  service is installed).
- **Service PATH** is captured at `omp-team service install`; re-run it after moving omp, tmux or notify-send.
- **Pool delivery fairness**: an unassigned wake goes to the idle instance with the fewest pending items; there is no
  claim protocol, so two implementers may pick the same open card — the second `team_card_move` to `in-progress`
  fails (`already in-progress`), which is the claim.
