// Five-field cron (minute hour day month weekday) in local time, as in crontab(5): numbers, ranges, steps, lists;
// day and weekday OR-ed when both are restricted. No names (MON, JAN), no @macros.

export interface Cron {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domAll: boolean;
  dowAll: boolean;
}

const FIELDS = [
  { name: "minute", lo: 0, hi: 59 },
  { name: "hour", lo: 0, hi: 23 },
  { name: "day", lo: 1, hi: 31 },
  { name: "month", lo: 1, hi: 12 },
  { name: "weekday", lo: 0, hi: 7 },
] as const;

function field(text: string, f: (typeof FIELDS)[number]): Set<number> {
  const out = new Set<number>();
  for (const item of text.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(item);
    if (!m) throw new Error(`cron: bad ${f.name} "${item}"`);
    const step = m[4] === undefined ? 1 : Number(m[4]);
    if (step < 1) throw new Error(`cron: bad ${f.name} "${item}"`);
    let from: number = f.lo;
    let to: number = f.hi;
    if (m[2] !== undefined) {
      from = Number(m[2]);
      // `N/S` runs to the field's end; plain `N` is one value.
      to = m[3] !== undefined ? Number(m[3]) : m[4] !== undefined ? f.hi : from;
    }
    for (const v of [from, to]) if (v < f.lo || v > f.hi) throw new Error(`cron: ${f.name} value ${v} out of range ${f.lo}–${f.hi}`);
    if (from > to) throw new Error(`cron: bad ${f.name} "${item}"`);
    for (let v = from; v <= to; v += step) out.add(f.name === "weekday" && v === 7 ? 0 : v);
  }
  return out;
}

export function parseCron(text: string): Cron {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 5) throw new Error(`cron: expected 5 fields (minute hour day month weekday), got ${parts.length}`);
  const [minute, hour, dom, month, dow] = parts.map((p, i) => field(p, FIELDS[i]!)) as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  return { minute, hour, dom, month, dow, domAll: parts[2] === "*", dowAll: parts[4] === "*" };
}

const SEARCH_MS = 4 * 366 * 24 * 3600_000;

/** The first whole local minute strictly after `after` that matches. */
export function nextFire(cron: Cron, after: Date): Date {
  const t = new Date(after.getTime());
  t.setSeconds(0, 0);
  t.setMinutes(t.getMinutes() + 1);
  const limit = after.getTime() + SEARCH_MS;
  while (t.getTime() <= limit) {
    if (!cron.month.has(t.getMonth() + 1)) {
      t.setMonth(t.getMonth() + 1, 1);
      t.setHours(0, 0, 0, 0);
      continue;
    }
    const d = t.getDate();
    const wd = t.getDay();
    const day = cron.domAll || cron.dowAll ? cron.dom.has(d) && cron.dow.has(wd) : cron.dom.has(d) || cron.dow.has(wd);
    if (!day) {
      t.setDate(d + 1);
      t.setHours(0, 0, 0, 0);
      continue;
    }
    if (!cron.hour.has(t.getHours())) {
      t.setHours(t.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!cron.minute.has(t.getMinutes())) {
      t.setMinutes(t.getMinutes() + 1, 0, 0);
      continue;
    }
    return t;
  }
  throw new Error("cron: never fires");
}
