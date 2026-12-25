// The per-role contract injected into every bound session's system prompt (and printed by `omp-team contract`).
// Rendered from the live config on every prompt, so prompts never drift from the rules the hub enforces.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { OWNER } from "../config/load.ts";
import type { CompiledConfig, EnvDef } from "../config/schema.ts";
import { worktreeSlot } from "../worktree/worktree.ts";
import { describeCondition } from "../workflow/conditions.ts";
import type { Actor } from "../workflow/types.ts";

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** `<emoji> <TAG>` plus `#N` for multi-instance roles: the session title prefix. */
export function titlePrefix(config: CompiledConfig, role: string, instance: number): string {
  const def = config.roles.get(role)!;
  return `${def.emoji} ${def.tag}${def.maxInstances > 1 ? `#${instance}` : ""}`;
}

export function labelOf(config: CompiledConfig, role: string, instance?: number): string {
  return role !== OWNER && instance !== undefined && config.instanceLimit(role) > 1 ? `${role}#${instance}` : role;
}

/** The env actions `role` may take on a copy it does not own (no access rule for an action: everyone may). */
function envMay(env: EnvDef, role: string): string[] {
  const allowed = (key: string) => !env.access.has(key) || env.access.get(key)!.has(role);
  const may = ["start", "stop", "restart"].filter(allowed);
  const tasks = [...env.tasks.keys()].filter((t) => (env.access.has(`run:${t}`) ? env.access.get(`run:${t}`)!.has(role) : allowed("run")));
  if (tasks.length) may.push(tasks.length === env.tasks.size ? "run" : `run (${tasks.join(", ")})`);
  if (allowed("hold")) may.push("hold");
  return may;
}

function envBullet(env: EnvDef, role: string, hasWorktree: boolean): string {
  const copies =
    env.copies === "shared"
      ? "shared: one copy, serves the checkout it is started from"
      : `one copy per worktree: ${env.id}@<slot>, ports via \${slot}${hasWorktree ? "; on your own copy you may do everything" : ""}`;
  const services = env.serviceOrder
    .map((name) => {
      const deps = env.services.get(name)!.dependsOn;
      return `${name}${deps.length ? ` (needs ${deps.join(", ")})` : ""}`;
    })
    .join(", ");
  const tasks = [...env.tasks.values()]
    .map((t) => `${t.name}${t.description ? ` — ${t.description}` : ""}${t.services === "start" ? " (serves your checkout first)" : ""}`)
    .join("; ");
  const may = envMay(env, role);
  return `- **${env.id}** (${copies})${env.description ? `: ${env.description}` : ""}${env.url ? `; url ${env.url}` : ""}. Services: ${services}.${tasks ? ` Tasks: ${tasks}.` : ""} You may: ${may.length ? may.join(", ") : "status and logs only"}.`;
}

function ownerText(config: CompiledConfig, status: string): string {
  const rules = config.raw.nextOwner.filter((r) => (Array.isArray(r.status) ? r.status : [r.status]).includes(status));
  if (!rules.length) return "—";
  return rules
    .map((r) => {
      const who = r.role === "$assignee" ? "the assignee" : r.role === "$filer" ? "the filing role" : r.role;
      const cond = describeCondition(r.when);
      return `${who}${cond ? ` (${cond})` : ""}${r.delivery === "queue" ? " — queued for its next run" : ""}`;
    })
    .join("; else ");
}

export function renderContract(config: CompiledConfig, root: string, actor: Actor): string {
  const def = config.roles.get(actor.role);
  if (!def) return `# Team contract\n\nUnknown role ${actor.role}.`;
  const out: string[] = [];
  const me = labelOf(config, actor.role, actor.instance);
  out.push(`# Team contract — you are ${titlePrefix(config, actor.role, actor.instance)} (role \`${actor.role}\`, address \`${me}\`)`);
  if (def.description) out.push(def.description);

  if (def.prompt) {
    try {
      out.push(readFileSync(resolve(root, def.prompt), "utf8").trim());
    } catch {
      out.push(`(prompt file ${def.prompt} is missing)`);
    }
  }
  if (config.handbook) {
    try {
      out.push(readFileSync(resolve(root, config.handbook), "utf8").trim());
    } catch {
      out.push(`(handbook file ${config.handbook} is missing)`);
    }
  }
  const slot = worktreeSlot(config, root, actor.role, actor.instance);
  if (slot) {
    out.push(
      [
        "## Your checkout",
        `Your worktree: ${slot.path} (branch ${slot.branch}). The main checkout ${root} is shared; the project's rules say who changes it. Prepared by: ${config.worktrees.setup ? `\`${config.worktrees.setup}\`` : "nothing"}.`,
      ].join("\n"),
    );
  }

  out.push(
    [
      "## Rules of the board",
      `- Cards live in the tracker (\`${config.trackerDir}\`). Change them ONLY with the team tools: \`team_card_create\`, \`team_card_move\`, \`team_card_comment\`, \`team_card_update\`. Read them with \`team_card_get\`, \`team_card_list\`, \`team_queue\`.`,
      `- Never edit, write, move or delete files under \`${config.trackerDir}\` with file tools or shell commands; such calls are blocked.`,
      "- Reach other roles with `team_send` (to = a role, or `role#N` for one instance). Never use `agent://peers` or `write agent://<pid>` to reach a role. A role with no live session gets the message when it starts.",
      "- The owner (the human) reads the team chat: what you end a turn with shows there. Send `team_send` to `owner` only for a question, a decision or a result that needs them; it notifies them.",
      "- Every status change needs a note (why: commit sha, superseding id, reason). The tools stamp `by`/`at` for you.",
      "- Change the card status in the same turn as the message that announces it.",
      "- `[cards]` messages are wake-ups from the board; a message about a card you already got is the same task, not a second one.",
      "- `team_who` lists live sessions; `team_queue` lists the cards waiting on you.",
      ...(config.raw.checklist
        ? [
            "- Build only the checklist items marked `[to implement]`: the owner approved those, no further word from him is needed. Anything else you notice is a new item (`team_card_checklist` add), one line; the owner decides on it while you go on. Comments never add scope.",
          ]
        : []),
      ...(config.raw.dependsOn
        ? [
            `- A card whose \`dependsOn\` (a list of card ids) names a card not yet ${config.raw.dependsOn.clearedAt.join("/")} waits: it is not in \`team_queue\` and wakes its next role when the last one clears. Set the order with \`dependsOn\`, not with messages.`,
          ]
        : []),
    ].join("\n"),
  );

  out.push(
    [
      "## Roles",
      "| role | title tag | instances | does |",
      "| --- | --- | --- | --- |",
      ...[...config.roles.values()].map(
        (r) => `| ${r.name} | ${r.emoji} ${r.tag} | ${r.maxInstances}${r.whenStopped === "start" ? ", starts on wake" : ""} | ${cell(r.description ?? "")} |`,
      ),
      `| ${OWNER} | (the human, via the board) | — | may do anything |`,
    ].join("\n"),
  );

  out.push(
    [
      "## Statuses",
      "| status | meaning | next owner |",
      "| --- | --- | --- |",
      ...config.statuses.map((s) => `| ${s} | ${cell(config.statusDescription.get(s) ?? "")} | ${cell(ownerText(config, s))} |`),
    ].join("\n"),
  );

  const mine: string[] = ["## What you may do"];
  const prefixes = config.prefixesOfRole.get(actor.role) ?? [];
  const creates = config.raw.create.filter((c) => c.by.includes(actor.role));
  if (creates.length && prefixes.length) {
    mine.push(`- File cards with prefix ${prefixes.join(", ")} in status:`);
    for (const c of creates) mine.push(`  - ${c.status.join(", ")}${c.when ? ` when ${describeCondition(c.when)}` : ""}`);
  } else mine.push("- You do not file cards.");
  const moves = config.raw.transitions.filter((t) => t.by.includes(actor.role));
  if (moves.length) {
    mine.push("- Move cards:");
    for (const t of moves) {
      const from = t.from === "*" ? "any status" : t.from.join(", ");
      const to = t.to === "*" ? "any status" : t.to.join(", ");
      mine.push(`  - ${from} → ${to}${t.when ? ` (${describeCondition(t.when)})` : ""}`);
    }
  } else mine.push("- You move no cards.");
  mine.push(
    config.assigners.has(actor.role)
      ? "- You may set or clear `assignee` on any card."
      : "- You may set `assignee` only on cards you filed.",
  );
  mine.push("- Comment on any card; `to` pings roles (each gets a turn). `owner` in `to` flags the card for the human.");
  out.push(mine.join("\n"));

  const machine: string[] = [];
  let locked = false;
  for (const rule of config.policy) {
    const allowed = !rule.allow || rule.allow.has(actor.role);
    if (!allowed) machine.push(`- ${rule.description}: reserved for ${[...rule.allow!].join(", ") || "nobody"}${rule.reason ? ` — ${rule.reason}` : ""}`);
    else if (rule.mainOnly) machine.push(`- ${rule.description}: main session only (not subagents)`);
    if (allowed && rule.lock) {
      locked = true;
      const capacity = config.resources.get(rule.lock)?.capacity ?? 1;
      machine.push(
        `- ${rule.description}: runs under lock \`${rule.lock}\` (${capacity === 1 ? "one at a time" : `${capacity} at a time`}; queued automatically, the wait shows in the output)`,
      );
    }
  }
  if (machine.length) {
    if (locked) {
      machine.push(
        "A command under a lock reaches the shell rewritten as `… cli.ts lock --specs … -- bash -c '<your command>'`: that is the team's lock wrapper, expected; report results as of the command you asked for.",
      );
    }
    out.push(
      ["## Machine rules (bash)", ...machine, "Do not work around these rules (scripts, other shells); ask the role that owns the action."].join("\n"),
    );
  }

  if (config.environments.size) {
    const checkout = slot?.label ?? "main";
    const turnMs = Math.max(...[...config.environments.values()].map((e) => e.turnMs ?? 0));
    out.push(
      [
        "## Environments",
        ...[...config.environments.values()].map((env) => envBullet(env, actor.role, !!slot)),
        "`team_env` shows state; `team_env_logs` the logs; `team_env_action` acts. Start/restart/stop/run return at once; the result arrives as an `[env]` message (or inline with `wait`).",
        `\`from\` defaults to your checkout (${checkout}); a shared copy serves one checkout at a time.`,
        `A hold (hold/release) makes other roles' changes queue until release or ${Math.round(Math.max(...[...config.environments.values()].map((e) => e.holdMs)) / 60_000)} min; queued restarts of the same checkout run once.`,
        ...(turnMs
          ? [
              `When a start, restart or task you asked for is done, the copy is yours for ${turnMs / 60_000} min. Release it as soon as you are done; hold it to keep it longer. To look at the checkout it already serves, use start: you share the turn.`,
            ]
          : []),
      ].join("\n"),
    );
  }

  const verbs = Object.entries(config.raw.verbs ?? {}).filter(
    ([, v]) => !v.from || v.from.includes(actor.role) || !v.to || v.to.includes(actor.role),
  );
  if (verbs.length) {
    out.push(
      [
        "## Message verbs (team_send `verb`)",
        "| verb | args | from | to | meaning |",
        "| --- | --- | --- | --- | --- |",
        ...verbs.map(
          ([name, v]) =>
            `| ${name} | ${cell(v.args ?? "")} | ${v.from?.join(", ") ?? "anyone"} | ${v.to?.join(", ") ?? "anyone"} | ${cell(v.description ?? "")} |`,
        ),
      ].join("\n"),
    );
  }
  return out.join("\n\n") + "\n";
}
