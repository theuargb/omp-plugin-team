# Board v2

Shipped in v1.1:
- the team console: live feed (SSE);
- card history (`<stateDir>/events.jsonl`, including external edits);
- filters;
- prompt editor;
- Reports tab (`allure-history`);
- Start buttons (tmux);
- Locks view.

## Next
- **Auth**: an optional token for exposing the board beyond loopback (behind a tunnel).
- **More report kinds**: JUnit XML and plain JSONL with a configurable pass/fail predicate, next to `allure-history`.
- **Session control beyond tmux**: `ctx.ui.openTerminal` when the host supports it; stopping a session from the board.
- **Notification channels**: Telegram or similar as built-ins (today: `notify.command` runs any script).
- **History-driven router**: route from `events.jsonl` instead of the per-card snapshot.
