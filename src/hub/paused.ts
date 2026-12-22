// Crew slots the owner paused (<stateDir>/paused.json): their sessions stay open and get no deliveries. Survives hub
// and session restarts.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isoNow } from "../shared/time.ts";

export class Paused {
  /** `role#instance` → since when. */
  private slots = new Map<string, string>();

  constructor(private readonly file?: string) {
    if (!file || !existsSync(file)) return;
    try {
      this.slots = new Map(Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, string>));
    } catch (error) {
      console.error(`paused: ${file} unreadable, nothing is paused: ${(error as Error).message}`);
    }
  }

  since(role: string, instance: number): string | undefined {
    return this.slots.get(`${role}#${instance}`);
  }

  has(slot: { role: string; instance: number }): boolean {
    return this.slots.has(`${slot.role}#${slot.instance}`);
  }

  set(role: string, instance: number, paused: boolean): void {
    const key = `${role}#${instance}`;
    if (paused === this.slots.has(key)) return;
    if (paused) this.slots.set(key, isoNow());
    else this.slots.delete(key);
    if (this.file) writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.slots), null, 1) + "\n");
  }
}
