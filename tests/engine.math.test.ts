import { describe, expect, it } from "vitest";
import {
  calculateLockParameters,
  cycleIncrease,
  initiativeWeight,
  pauseAdjustedMilliseconds,
  takeIncrease,
  takeLockPreview,
  turnCarryover,
} from "../src/engine";

describe("ELEPHANT+ lock and initiative formulas", () => {
  it("uses the exact demand, scaling, base, and factor formulas", () => {
    const result = calculateLockParameters(20, {
      favorite: { taken: 8, opportunities: 20 },
      quiet: { taken: 0, opportunities: 4 },
    });
    const favoriteD = 20 * 8.5 / 30;
    const quietD = 20 * 0.5 / 14;
    expect(result.favorite!.d).toBe(favoriteD);
    expect(result.quiet!.d).toBe(quietD);
    expect(result.favorite!.s).toBe(0.1); // the floor is on the scaling factor
    expect(result.quiet!.s).toBeCloseTo((1 - quietD / favoriteD) ** 2, 12);
    expect(result.favorite!.w).toBeCloseTo(0.75 ** favoriteD, 12);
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

