// The copies of every environment: one for `shared`, `<id>@main` + one per worktree slot for `per-worktree`.
import type { CompiledConfig, EnvDef } from "../config/schema.ts";

export interface CopyOwner {
  role: string;
  instance: number;
  /** `implementer#2` or `review`. */
  label: string;
  /** `implementer-2` or `review` (the worktree slot name). */
  slotName: string;
}

export interface CopyDef {
  name: string;
  env: EnvDef;
  /** 0 for shared copies and `@main`; 1, 2, … per worktree slot in role order (feeds `${slot}` / `${port:N}`). */
  slot: number;
  owner?: CopyOwner;
}

/** Slot label and worktree slot name of a role instance. */
export function slotNames(config: CompiledConfig, role: string, instance: number): { label: string; slotName: string } {
  const many = (config.roles.get(role)?.maxInstances ?? 1) > 1;
  return many ? { label: `${role}#${instance}`, slotName: `${role}-${instance}` } : { label: role, slotName: role };
}

/** Slot name of a checkout label: `implementer#2` → `implementer-2`, `review` → `review`, `main` → `main`. */
export function slotNameOf(checkout: string): string {
  return checkout.replace("#", "-");
}

export function envCopies(config: CompiledConfig): CopyDef[] {
  const out: CopyDef[] = [];
  for (const env of config.environments.values()) {
    if (env.copies === "shared") {
      out.push({ name: env.id, env, slot: 0 });
      continue;
    }
    out.push({ name: `${env.id}@main`, env, slot: 0 });
    let slot = 0;
    for (const role of config.roles.values()) {
      if (!role.worktree) continue;
      for (let instance = 1; instance <= role.maxInstances; instance++) {
        const { label, slotName } = slotNames(config, role.name, instance);
        slot++;
        out.push({ name: `${env.id}@${slotName}`, env, slot, owner: { role: role.name, instance, label, slotName } });
      }
    }
  }
  return out;
}
