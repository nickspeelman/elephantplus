import { describe, expect, it } from "vitest";
import {
  calculateLockParameters,
  cycleIncrease,
  initiativeWeight,
  LOWEST_UNTAKEN_BONUS_LOCK_INITIALIZATION,
  pauseAdjustedMilliseconds,
  takeIncrease,
  takeLockPreview,
  turnCarryover,
  UNTAKEN_BONUS_LOCK_INITIALIZATION,
} from "../src/engine";

describe("ELEPHANT+ lock and initiative formulas", () => {
  it("uses the exact demand, scaling, base, and factor formulas", () => {
    const result = calculateLockParameters(20, {
      favorite: { taken: 8, opportunities: 20 },
      quiet: { taken: 0, opportunities: 4 },
    }, "legacy");
    const favoriteD = 20 * 8.5 / 30;
    const quietD = 20 * 0.5 / 14;
    expect(result.favorite!.d).toBe(favoriteD);
    expect(result.quiet!.d).toBe(quietD);
    expect(result.favorite!.s).toBe(0.1); // the floor is on the scaling factor
    expect(result.quiet!.s).toBeCloseTo((1 - quietD / favoriteD) ** 2, 12);
    expect(result.favorite!.w).toBeCloseTo(0.75 ** favoriteD, 12);
    const quietWeight = 0.75 ** quietD;
    const quietScale = (1 - quietD / favoriteD) ** 2;
    const p = 7 + 30 * quietWeight;
    expect(result.quiet!.base).toBeCloseTo(1.2 * quietScale * (2
      + 33.2 * ((Math.min(p, 35.2) - 7) / 28.2) ** 1.75 + Math.max(0, p - 35.2)), 12);
    expect(result.quiet!.factor).toBeCloseTo(1.2 * quietScale * (0.35 + 0.65 * quietWeight), 12);
  });

  it("starts untaken and never-offered gifts 10 points above the lowest original base", () => {
    const counts = {
      untaken: { taken: 0, opportunities: 19 },
      unoffered: { taken: 0, opportunities: 0 },
      sometimesTaken: { taken: 1, opportunities: 19 },
      frequentlyTaken: { taken: 6, opportunities: 24 },
    };
    const legacy = calculateLockParameters(20, counts, "legacy");
    const current = calculateLockParameters(20, counts, LOWEST_UNTAKEN_BONUS_LOCK_INITIALIZATION);
    expect(legacy.frequentlyTaken!.base).toBe(Math.min(...Object.values(legacy).map(({ base }) => base)));
    const expected = legacy.frequentlyTaken!.base + 10;

    expect(current.untaken).toEqual({ ...legacy.untaken!, base: expected });
    expect(current.unoffered).toEqual({ ...legacy.unoffered!, base: expected });
    expect(current.sometimesTaken).toEqual(legacy.sometimesTaken);
    expect(current.frequentlyTaken).toEqual(legacy.frequentlyTaken);
  });

  it("includes an untaken gift when its regular formula gives the lowest starting base", () => {
    const counts = {
      unoffered: { taken: 0, opportunities: 0 },
      sometimesTaken: { taken: 1, opportunities: 100 },
      oftenTaken: { taken: 20, opportunities: 1_000 },
    };
    const regular = calculateLockParameters(20, counts, "legacy");
    const current = calculateLockParameters(20, counts);
    expect(regular.unoffered!.base).toBeLessThan(regular.sometimesTaken!.base);
    expect(regular.unoffered!.base).toBeLessThan(regular.oftenTaken!.base);
    expect(current.unoffered).toEqual({ ...regular.unoffered!, base: regular.unoffered!.base + 10 });
  });

  it("applies the 10-point bonus when everyone passes", () => {
    const allPassed = calculateLockParameters(20, {
      lamp: { taken: 0, opportunities: 19 },
      puzzle: { taken: 0, opportunities: 19 },
    });
    expect(allPassed.lamp!.base).toBeCloseTo(13.972084951088776, 12);
    expect(allPassed.puzzle!.base).toBe(allPassed.lamp!.base);
    expect(takeLockPreview(allPassed.lamp!.base, allPassed.lamp!.factor, 0, 0)).toBe(0);
  });

  it("caps starting odds at 40 percent and preserves the old 55 percent cap for replay", () => {
    const highDemand = {
      untaken: { taken: 0, opportunities: 100 },
      rarelyTaken: { taken: 1, opportunities: 1_000 },
      oftenTaken: { taken: 20, opportunities: 30 },
    };
    const regular = calculateLockParameters(20, highDemand, "legacy");
    const oldBonus = calculateLockParameters(20, highDemand, UNTAKEN_BONUS_LOCK_INITIALIZATION);
    const current = calculateLockParameters(20, highDemand);
    expect(regular.rarelyTaken!.base).toBeGreaterThan(40);
    expect(current.rarelyTaken).toEqual({ ...regular.rarelyTaken!, base: 40 });
    expect(current.untaken).toEqual({ ...regular.untaken!, base: regular.oftenTaken!.base + 10 });
    expect(oldBonus.untaken!.base).toBe(55);
    expect(oldBonus.rarelyTaken).toEqual(regular.rarelyTaken);
  });

  it("uses post-increment chain and per-gift counts", () => {
    const factor = 0.8;
    expect(takeIncrease(0.5, factor, 1, 1)).toBeCloseTo(17 * factor, 12);
    expect(takeIncrease(0.5, factor, 1, 13)).toBeCloseTo(34 * factor, 12);
    expect(takeIncrease(0.5, factor, 2, 1)).toBeCloseTo(17 * factor * 1.25, 12);
    const preview = takeLockPreview(90, factor, 0, 0);
    expect(preview).toBeCloseTo(Math.max(0, Math.min(1, 1.5 - 10 / (17 * factor))), 12);
  });

  it("applies the selected cooldown and cycle formulas", () => {
    expect(turnCarryover(20, 70, 0.4, 0.5)).toBeCloseTo(21, 12);
    expect(cycleIncrease(0.5, 0.8, 1)).toBeCloseTo(16, 12);
    expect(cycleIncrease(0.5, 0.8, 3)).toBeCloseTo(24, 12);
  });

  it("subtracts intersecting pauses from initiative waits", () => {
    const start = "2026-12-10T18:00:00.000Z";
    const end = "2026-12-10T18:12:00.000Z";
    const pauses = [{
      startedAt: "2026-12-10T18:04:00.000Z",
      endedAt: "2026-12-10T18:06:00.000Z",
    }];
    expect(pauseAdjustedMilliseconds(start, end, pauses)).toBe(10 * 60_000);
    expect(initiativeWeight(start, end, pauses)).toBe(3);
    expect(initiativeWeight("2026-12-10T18:07:00.000Z", end, pauses)).toBe(2);
  });
});

