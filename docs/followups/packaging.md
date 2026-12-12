# Packaging

- Publish `omp-team` to npm (`omp plugin install omp-team`); today it is linked from a checkout.
- The hub runs under `bun` (TypeScript source). Bundle it to one JS file (`bun build --target=bun`) or a compiled
  binary (`bun build --compile`) shipped per platform, so machines without bun on PATH work; or run the hub inside
  omp's own runtime if omp exposes one for plugins.
- `omp-team` bin on PATH for linked plugins (today: `alias omp-team="bun <dir>/src/cli.ts"`).
- Config `version` migrations: `omp-team config migrate` rewrites old shapes, keeping comments (jsonc-parser edits).
- JSON schema for team.jsonc (generated from zod) referenced by `$schema` for editor completion.
- Hub/plugin version skew: v1 warns; add a protocol version and refuse incompatible clients.
