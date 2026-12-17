import type { GiftId, PauseInterval, Round2GiftCounts } from "../shared/domain";

export interface LockParameters {
  d: number;
  w: number;
  s: number;
  factor: number;
  base: number;
}

export const UNTAKEN_BONUS_LOCK_INITIALIZATION = "untaken-bonus-v1";
export const LOWEST_UNTAKEN_BONUS_LOCK_INITIALIZATION = "untaken-lowest-bonus-v2";
const UNTAKEN_LOCK_BONUS_POINTS = 10;
const MAX_STARTING_LOCK_ODDS = 40;

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

export function calculateLockParameters(
  playerCount: number,
  counts: Record<GiftId, Round2GiftCounts>,
  initialization: "legacy" | typeof UNTAKEN_BONUS_LOCK_INITIALIZATION | typeof LOWEST_UNTAKEN_BONUS_LOCK_INITIALIZATION = LOWEST_UNTAKEN_BONUS_LOCK_INITIALIZATION,
): Record<GiftId, LockParameters> {
  const demand = Object.fromEntries(
    Object.entries(counts).map(([giftId, count]) => [
      giftId,
      playerCount * (count.taken + 0.5) / (count.opportunities + playerCount / 2),
    ]),
  ) as Record<GiftId, number>;
  const maxDemand = Math.max(...Object.values(demand));
  const result: Record<GiftId, LockParameters> = {};
  for (const giftId of Object.keys(demand).sort()) {
    const d = demand[giftId]!;
    const w = 0.75 ** d;
    const s = Math.max(0.10, (1 - d / maxDemand) ** 2);
    const p = 7 + 30 * w;
    const base = 1.2 * s * (
      2
      + 33.2 * ((Math.min(p, 35.2) - 7) / 28.2) ** 1.75
      + Math.max(0, p - 35.2)
    );
    const factor = 1.2 * s * (0.35 + 0.65 * w);
    result[giftId] = { d, w, s, factor, base };
  }
  if (initialization === "legacy") return result;
  const originalBases = Object.values(result).map(({ base }) => base);
  if (initialization === UNTAKEN_BONUS_LOCK_INITIALIZATION) {
    const untakenBase = Math.min(55, Math.max(...originalBases) + 15);
    for (const [giftId, count] of Object.entries(counts)) {
      if (count.taken === 0) result[giftId]!.base = untakenBase;
    }
    return result;
  }

  const untakenBase = Math.min(MAX_STARTING_LOCK_ODDS, Math.min(...originalBases) + UNTAKEN_LOCK_BONUS_POINTS);
  for (const [giftId, parameters] of Object.entries(result)) {
    parameters.base = counts[giftId]!.taken === 0 ? untakenBase : Math.min(MAX_STARTING_LOCK_ODDS, parameters.base);
  }
  return result;
}

export function takeIncrease(
  sample: number,
  factor: number,
  postIncrementGiftTakes: number,
  postIncrementSuccessfulSwaps: number,
): number {
  const u = 0.5 + sample;
  return u
    * 17
    * factor
    * (1 + 0.25 * (postIncrementGiftTakes - 1))
    * (1 + ((postIncrementSuccessfulSwaps - 1) / 12) ** 2);
}

export function takeLockPreview(
  current: number,
  factor: number,
  currentGiftTakes: number,
  currentSuccessfulSwaps: number,
): number {
  if (current >= 100) return 1;
  const meanIncrease = 17
    * factor
    * (1 + 0.25 * currentGiftTakes)
    * (1 + (currentSuccessfulSwaps / 12) ** 2);
  if (meanIncrease <= 0) return 0;
  return clamp(1.5 - (100 - current) / meanIncrease, 0, 1);
}

export function turnCarryover(base: number, current: number, s: number, w: number): number {
  return base + (current - base) * s * (0.02 + 0.06 * w);
}

export function cycleIncrease(sample: number, factor: number, cycle: number): number {
  return (0.5 + sample) * 20 * factor * (1 + 0.25 * (cycle - 1));
}

export function pauseAdjustedMilliseconds(
  from: string,
  to: string,
  pauses: PauseInterval[],
): number {
  const start = Date.parse(from);
  const end = Date.parse(to);
  let paused = 0;
  for (const interval of pauses) {
    const pauseStart = Date.parse(interval.startedAt);
    const pauseEnd = interval.endedAt ? Date.parse(interval.endedAt) : end;
    paused += Math.max(0, Math.min(end, pauseEnd) - Math.max(start, pauseStart));
  }
  return Math.max(0, end - start - paused);
}

export function initiativeWeight(
  lastDecisionOrRoundStart: string,
  drawAt: string,
  pauses: PauseInterval[],
): number {
  return initiativeWeightForWait(pauseAdjustedMilliseconds(lastDecisionOrRoundStart, drawAt, pauses));
}

export function initiativeWeightForWait(activeWaitMilliseconds: number): number {
  return 1 + activeWaitMilliseconds / 300_000;
}

export function chooseWeighted<T>(
  entries: Array<{ value: T; weight: number }>,
  sample: number,
): T {
  const total = entries.reduce((sum, item) => sum + item.weight, 0);
  let cursor = sample * total;
  for (const entry of entries) {
    cursor -= entry.weight;
    if (cursor < 0) return entry.value;
  }
  return entries[entries.length - 1]!.value;
}

