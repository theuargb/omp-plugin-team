/** ISO timestamp without milliseconds, the card format (`2026-12-12T12:31:20Z`). */
export function isoNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000 } as const;

/** `30s`, `10m`, `2h` → milliseconds (the config schema checks the format). */
export function parseDuration(text: string): number {
  const m = /^(\d+)([smh])$/.exec(text);
  if (!m) throw new Error(`invalid duration ${text} (use <n>s|m|h)`);
  return Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS];
}
