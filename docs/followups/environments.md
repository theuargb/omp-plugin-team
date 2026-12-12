# Environment adapters

The "stand" (dev server QA tests on) and live targets become named environments behind one port.

## Port
```ts
interface Environment {
  up(opts?): Promise<void>; down(): Promise<void>; restart(): Promise<void>;
  status(): Promise<{ state: "up" | "down" | "starting" | "error"; url?: string; detail?: string }>;
  logs(opts: { tail?: number; since?: string }): Promise<string>;
  exec?(cmd: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}
```
Adapters: `host` (shell commands + pid file + health URL — covers the starter's `.agents/bin/stand`),
`compose` (docker/podman compose project), `qemu` (VM image, snapshot/reset, port forwards), `coolify` (API: deploy,
status, logs of an application).

## Config
```jsonc
"environments": {
  "dev":  { "kind": "host", "up": "pnpm stand up", "down": "pnpm stand down", "health": "http://127.0.0.1:8787/health",
            "owner": "qa", "lock": "stand:dev" },
  "prod": { "kind": "coolify", "url": "https://coolify.example", "app": "abc123", "tokenEnv": "COOLIFY_TOKEN",
            "owner": "deploy", "mutate": ["deploy"] }
}
```
- `owner`: the role allowed to mutate (up/down/restart/deploy); others may read status/logs.
- Agent tools: `team_env_status`, `team_env_logs`, `team_env_action {env, action}` (checked against `owner`/`mutate`).
- The verb `STAND restart|reset|status` maps to `team_env_action` on the env QA owns, so other roles ask QA instead of
  touching it — or the policy lets them call status directly.
- Board tab "Environments": state, URL, last action and who did it, logs tail.

## Acceptance
- `host` adapter reproduces the starter's stand script behaviour.
- A compose env and a qemu env pass the same adapter contract test (up → status up → logs → down).
- Coolify adapter against a real instance (manual, token from env).
