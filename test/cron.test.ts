// Five-field cron: parse errors and next fire times (local time; dates built from local fields).
import { describe, expect, test } from "bun:test";
import { nextFire, parseCron } from "../src/schedule/cron.ts";

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);
const next = (cron: string, from: Date) => nextFire(parseCron(cron), from);

describe("cron", () => {
  test("parse errors name the field", () => {
    expect(() => parseCron("0 1 * *")).toThrow("cron: expected 5 fields (minute hour day month weekday), got 4");
    expect(() => parseCron("60 * * * *")).toThrow("cron: minute value 60 out of range 0–59");
    expect(() => parseCron("0 0 * * MON")).toThrow('cron: bad weekday "MON"');
    expect(() => parseCron("0 0 * * 5-1")).toThrow('cron: bad weekday "5-1"');
  });

  test("daily: the next fire is strictly after the given time", () => {
    expect(next("0 1 * * *", at(2026, 12, 12, 0, 30))).toEqual(at(2026, 12, 12, 1, 0));
    expect(next("0 1 * * *", at(2026, 12, 12, 1, 0))).toEqual(at(2026, 12, 13, 1, 0));
  });

  test("weekly, steps and ranges across a weekend", () => {
    expect(next("0 3 * * 1", at(2026, 12, 12, 10, 0))).toEqual(at(2026, 12, 14, 3, 0)); // Sat → Mon
    expect(next("*/15 9-17 * * 1-5", at(2026, 12, 11, 17, 50))).toEqual(at(2026, 12, 14, 9, 0)); // Fri late → Mon
    expect(next("*/15 9-17 * * 1-5", at(2026, 12, 14, 9, 1))).toEqual(at(2026, 12, 14, 9, 15));
  });

  test("day and weekday both restricted: either matches; weekday 7 is Sunday", () => {
    expect(next("0 0 13 * 5", at(2026, 12, 1))).toEqual(at(2026, 12, 4)); // Friday the 4th before the 13th
    expect(next("0 0 * * 7", at(2026, 12, 12, 12))).toEqual(at(2026, 12, 13));
    expect(next("30 6 1,15 * *", at(2026, 12, 2))).toEqual(at(2026, 12, 15, 6, 30));
    expect(next("0 0 1 1 *", at(2026, 12, 12))).toEqual(at(2027, 1, 1));
  });

  test("a date that never exists never fires", () => {
    expect(() => next("0 0 30 2 *", at(2026, 12, 12))).toThrow("cron: never fires");
  });
});
