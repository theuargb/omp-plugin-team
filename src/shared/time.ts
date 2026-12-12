/** ISO timestamp without milliseconds, the card format (`2026-12-12T12:31:20Z`). */
export function isoNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}
