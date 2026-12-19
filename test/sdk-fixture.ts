import { rmSync } from "node:fs";
import { fixtureRoot } from "./helpers.ts";

// omp caches its agent directory and extension registry process-wide.
export async function runFixture(script: string) {
  const root = fixtureRoot();
  const child = Bun.spawn([process.execPath, `${import.meta.dir}/${script}`], {
    cwd: root,
    env: {
      PATH: process.env.PATH, HOME: root, PI_CODING_AGENT_DIR: `${root}/agent`, OMP_TEAM_CONFIG: `${root}/.agents/team.jsonc`, OMP_TEAM_ROLE: "review",
      OMP_TEAM_HOME: `${root}/.home`,
      // Under a bun embedded in another binary (`BUN_BE_BUN=1 omp test`), process.execPath is that binary.
      ...(process.env.BUN_BE_BUN ? { BUN_BE_BUN: process.env.BUN_BE_BUN } : {}),
    },
    stdout: "inherit", stderr: "inherit",
  });
  const timer = setTimeout(() => child.kill(), 25000);
  try {
    if (await child.exited !== 0) throw new Error(`${script} failed`);
  } finally {
    clearTimeout(timer);
    rmSync(root, { recursive: true, force: true });
  }
}
