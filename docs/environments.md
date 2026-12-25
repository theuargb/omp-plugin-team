# Environments and worktrees

An **environment** is a set of long-running **services** and one-off **tasks** that the hub supervises, plain shell
throughout. Agents act on it through tools under per-role access rules; results arrive as `[env]` messages.
A **worktree** is a persistent git checkout per role instance, so several agents can change code at once.

## `environments`

`environments.<id>` (id: `^[a-z][a-z0-9-]*$`), strict object:

| key | meaning |
|---|---|
| `description` | text shown in the contract, board and results |
| `url` | templated; shown in the contract, board and results |
| `copies` | `"shared"` (default: one copy, serves any checkout) \| `"per-worktree"` (one copy per worktree; needs a role with `worktree: true`) |
| `cwd` | checkout-relative working directory, default `"."` |
| `env` | `NAME → value` (templated) added to every command |
| `services` | `name → service`, at least one |
| `tasks` | `name → task` |
| `access` | `action → [roles]`; keys `start`, `stop`, `restart`, `hold`, `run`, `run:<task>`. A missing key = every role. The owner may always act |
| `holdMinutes` | 1–1440, default 240 |
| `turnMinutes` | 1–240: whoever a start, restart or task was for keeps a shared copy this long once it is ready (Turns below). Absent: no turns |

Service:

| key | meaning |
|---|---|
| `description` | |
| `start` | shell command; must stay in the foreground unless `detached` |
| `ready` | probe command; exit 0 = ready. Without it the service is running at once |
| `readyTimeout` | `"<n>s\|m\|h"`, default `"10m"` |
| `stop` | command run before the process group is signalled (SIGTERM, then SIGKILL after 30 s) |
| `detached` | `start` daemonizes and exits 0; requires `check` and `stop` |
| `check` | liveness probe for detached services, run every 30 s; non-zero = unexpected exit |
| `dependsOn` | service names; started first, stopped last |
| `startLock` | resource an operation that starts the service takes before it stops anything, and holds until it ends |

Task:

| key | meaning |
|---|---|
| `description` | |
| `command` | shell command |
| `dependsOn` | task names, run first; the first failure stops the run |
| `services` | `"keep"` (default) \| `"stop"` (stop all services first) \| `"restart"` (stop first, start the same services again after success) \| `"start"` (start the services from the requester's checkout first, switching the copy when it serves another; running the task then needs `start` access too) |
| `lock` | resource taken before the services are stopped, held until the run ends |
| `timeout` | `"<n>s\|m\|h"`, default `"1h"` |

Config errors (unknown `dependsOn`, cycles, `detached` without `check`/`stop`, unknown resources or roles,
`run:<task>` for a missing task) fail at load.

### Templates

In `start`, `ready`, `stop`, `check`, `command`, `cwd`, `url` and `env` values: `${slot}`, `${checkout}`, `${name}`
(copy name), `${env}` (environment id) and `${port:N}` (= N + slot). Any other `${…}` goes to bash untouched.
Commands also get `OMP_TEAM_ENV`, `OMP_TEAM_COPY`, `OMP_TEAM_SLOT`, `OMP_TEAM_CHECKOUT`, `OMP_TEAM_MAIN`.

### Copies and slots

- `shared`: one copy named `<id>`, slot 0.
- `per-worktree`: `<id>@main` (slot 0), then `<id>@<slot name>` for each role with `worktree: true` in `roles` order,
  each instance 1..`maxInstances`, slots 1, 2, … in that order. **Reordering roles or changing `maxInstances`
  changes slot numbers and so `${port:N}` values.** A per-worktree copy serves only its own checkout.

A copy runs from one checkout (`main`, or a worktree slot like `implementer#2`); starting from another checkout
stops the services first.

## Access, holds, queue

- The actor's checkout is its worktree slot when its role has a worktree, else `main`.
- `team_env_action` `from` picks the checkout to serve; default: the actor's own.
- One op runs per copy at a time; the rest queue. Queued and waiting `start`/`restart` ops of the same service and
  `from` merge (one run, every requester gets the result).
- An op first takes every lock it needs (`startLock` of the services it starts, `lock` of its tasks), once, and only
  then stops or starts anything. Until then it is `waiting`: the copy keeps serving its old checkout, and `team_env`
  says `still serving <checkout>@<commit>`. After 2 hours it gives up and fails, with the copy as it was.
- A hold placed while another role's op is waiting puts that op back in the queue; it keeps its place in line for the
  lock. The commit it serves is read when it gets the locks.
- `hold` blocks other roles' changes: they queue until `release`, the hold expires (`holdMinutes`), or the holder's
  session is gone for 2 minutes. Re-holding extends; while others wait, only up to `holdMinutes` after the hold (or the
  turn before it) began. Only the holder or the owner releases. The owner is never blocked.
- **Turns** (`turnMinutes`): a finished `start`, `restart` or task holds the copy for everyone who asked for it, and the
  result says for how long and who is next. `release` gives it up early (each holder for itself), `hold` turns it into a
  hold. A holder's own restarts run at once; while others wait they don't renew the turn, but the start-up time is
  added back. A `start` from the checkout it already serves shares the running turn without a restart. Holders are told
  when someone starts to wait, and when their turn ran out and the next op starts.
- A service that exits while `running` becomes `failed`; the owner is notified, and the holder gets an `[env]` message
  with the log tail.
- Status and logs are free for everyone.

## Tools

| tool | |
|---|---|
| `team_env` `{env?}` | one line per copy; with `env`, services, tasks, queue, recent ops, `you may: …` |
| `team_env_logs` `{env, service?, task?, lines?}` | log tail |
| `team_env_action` `{env?, action, service?, task?, from?, reason?, wait?}` | `action`: `start`, `stop`, `restart`, `run`, `hold`, `release`. Returns at once; `wait` (≤ 600 s) returns the result inline |

`env` may be a copy name, or an environment id (a per-worktree id resolves to the actor's own copy); it can be
omitted when only one environment exists.

### Results

Delivered to every requester that did not `wait`:

```
[env] dev restart for implementer#2: READY — http://localhost:8787 serves implementer#2 @ a1b2c3d+dirty (started in 3m35s, waited 21m02s)
[env] dev stop for qa: STOPPED
[env] dev run reset for qa: DONE (exit 0, 3m12s)
[env] dev restart for qa: FAILED — exited 1 before ready
<last 40 lines of the failing log>
```

`waited` is the time from the request until the op had its locks (queue, hold and lock); under a second it is left out.

Logs live in `<stateDir>/env/<copy>/<service>.log` (the previous run in `.log.1`) and `task-<name>.log`.

## CLI

```
omp-team env [list]
omp-team env logs <copy> [--service S | --task T] [--lines N]
omp-team env start|stop|restart <copy> [--service S] [--from SLOT]
omp-team env run <copy> <task>
omp-team env hold <copy> --reason R
omp-team env release <copy>
```

Run as the owner, waiting up to 600 s; exit 1 on `FAILED`.

Hub restart: running services keep running and are re-adopted; a service that was still starting is killed and
marked `failed`; a running op fails with `hub restarted during this op; check team_env and retry`; queued ops
stay queued, and waiting ones ask for their locks again.

## `worktrees` and `roles.<r>.worktree`

`worktree: true` on a role gives every instance a persistent worktree at `<dir>/<name>`, branch `team/<name>`.
`name` is `<role>-<instance>` when `maxInstances > 1`, else `<role>`; the label is `implementer#2` / `review`.
Sessions of that role start in the worktree. Clients started inside a linked worktree resolve to the main checkout's team.

| key | meaning |
|---|---|
| `dir` | default `../<repo>-worktrees` |
| `base` | branch new worktree branches start from; default the main checkout's current branch |
| `setup` | shell command run in the worktree (env `OMP_TEAM_MAIN`, `OMP_TEAM_WORKTREE`, `OMP_TEAM_WORKTREE_NAME`); a script not yet on the base branch: `"$OMP_TEAM_MAIN"/path/to/script` |
| `setupWhen` | worktree-relative files; `setup` re-runs when they or `setup` change |
| `setupLock` | resource held while the first `setup` of a worktree runs; re-runs do not queue for it |

Setup runs on every session start and `omp-team worktree prepare` when needed; output in
`<stateDir>/worktrees/<name>.setup.log`.

```
omp-team worktree [list]
omp-team worktree prepare <role>[#N]
omp-team worktree remove <role>[#N] [--force]    # refused while the session runs; the branch is kept
```

A role's first launch in a worktree starts a fresh omp session (sessions are per cwd).

## Samples

Shared stand (one `pnpm dev`, any checkout):

```jsonc
{
  "resources": { "machine-heavy": {} },
  "worktrees": { "base": "trunk", "setup": "\"$OMP_TEAM_MAIN\"/.agents/bin/worktree-setup",
                 "setupWhen": ["pnpm-lock.yaml"], "setupLock": "machine-heavy" },
  "environments": {
    "dev": {
      "description": "the local dev stand",
      "url": "http://localhost:8787",
      "env": { "LOCAL_ADMIN_USERNAME": "qa_admin" },
      "services": {
        "app": { "start": "exec pnpm dev dev", "ready": "curl -s -o /dev/null --max-time 3 http://localhost:8787",
                 "readyTimeout": "20m", "startLock": "machine-heavy" }
      },
      "tasks": {
        "reset": { "description": "restore golden data", "command": ".agents/bin/stand-reset",
                   "services": "restart", "lock": "machine-heavy", "timeout": "1h" },
        "wipe": { "description": "empty database", "command": ".agents/bin/stand-wipe",
                  "services": "stop", "lock": "machine-heavy", "timeout": "30m" }
      },
      "access": { "start": ["qa", "implementer"], "restart": ["qa", "implementer"],
                  "stop": ["qa"], "hold": ["qa"], "run": ["qa"] }
    }
  }
}
```

Magento through warden (detached daemon, liveness by `check`):

```jsonc
{
  "environments": {
    "shop": {
      "description": "Magento 2 via warden",
      "url": "https://app.shop.test",
      "services": {
        "stack": {
          "start": "warden env up",
          "detached": true,
          "check": "test -n \"$(warden env ps --status running -q php-fpm)\"",
          "ready": "curl -sk -o /dev/null --max-time 5 https://app.shop.test",
          "stop": "warden env down"
        }
      },
      "tasks": {
        "setup-upgrade": { "description": "bin/magento setup:upgrade", "command": "warden env exec -T php-fpm bin/magento setup:upgrade",
                           "services": "start", "timeout": "30m" },
        "reindex": { "description": "bin/magento indexer:reindex", "command": "warden env exec -T php-fpm bin/magento indexer:reindex",
                     "services": "start", "timeout": "1h" }
      },
      "access": { "stop": ["qa"], "run": ["qa", "implementer"] }
    }
  }
}
```

Game cluster, one copy per worktree (`db` → `login` → `world`, ports shifted by slot):

```jsonc
{
  "environments": {
    "game": {
      "description": "login + world servers on a Postgres",
      "copies": "per-worktree",
      "url": "tcp://localhost:${port:7100}",
      "services": {
        "db": { "start": "exec postgres -D .data/${slot} -p ${port:5500}", "ready": "pg_isready -p ${port:5500}" },
        "login": { "start": "exec ./bin/login --port ${port:7000} --db ${port:5500}",
                   "ready": "nc -z localhost ${port:7000}", "dependsOn": ["db"] },
        "world": { "start": "exec ./bin/world --port ${port:7100} --login ${port:7000}",
                   "ready": "nc -z localhost ${port:7100}", "dependsOn": ["login"] }
      },
      "tasks": { "seed": { "command": "./bin/seed --db ${port:5500}", "services": "keep" } }
    }
  }
}
```

Slots: `game@main` → 7100, then `game@implementer-1` → 7101, `game@implementer-2` → 7102, …
