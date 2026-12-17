import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BoardTakeMoment, getRoomTakeStages } from "../src/ui/BoardTakeMoment";
import { normalizePublicEvent, normalizeSnapshot, type JsonRecord } from "../src/ui/model";

const snapshot = normalizeSnapshot({
  gameId: "game",
  phase: "round3",
  players: [{ id: "lee", name: "Lee", pronouns: "they/them" }],
  gifts: [{ id: "lamp", name: "Lamp" }, { id: "puzzle", name: "Puzzle" }, { id: "red", kind: "box", name: "Mystery Box Red" }],
});

function publicEvent(id: string, type: string, data: JsonRecord) {
  return normalizePublicEvent({ id, type, data });
}

describe("room take moments", () => {
  it("shows a committed defensive roll and the offered choice without calling it a lock", () => {
    const stages = getRoomTakeStages(snapshot, [
      publicEvent("attempt", "TAKE_ATTEMPTED", { target: { kind: "player", playerId: "lee", giftId: "lamp" } }),
      publicEvent("roll", "DEFENSE_ROLLED", { giftId: "lamp", probability: 0.275, hit: true }),
      publicEvent("offer", "DEFENSIVE_DECISION_OFFERED", { targetGiftId: "lamp", defenderId: "lee" }),
    ]);
    expect(stages).toMatchObject([
      { kind: "roll", key: "roll", giftName: "Lamp", oddsPercent: expect.closeTo(27.5, 10) },
      { kind: "offer", key: "offer", giftName: "Lamp", defenderName: "Lee" },
    ]);
  });

  it("holds the missed defensive roll before the take increase and keeps exact take odds", () => {
    const stages = getRoomTakeStages(snapshot, [
      publicEvent("off", "DEFENSE_ROLLED", { giftId: "lamp", probability: 0.895, hit: false }),
      publicEvent("swap", "SWAP_COMPLETED", { targetGiftId: "lamp" }),
      publicEvent("rise", "LOCK_ODDS_CHANGED", { giftId: "lamp", before: 89.5, after: 102.067, trigger: "successful-player-take" }),
      publicEvent("lock", "GIFT_LOCKED", { giftId: "lamp", playerId: "lee", cause: "take" }),
    ]);
    expect(stages).toMatchObject([
      { kind: "roll", key: "off" },
      { kind: "roll-result", giftName: "Lamp", key: "off:result" },
      { kind: "increase", beforePercent: 89.5, afterPercent: 102.067, key: "rise" },
      { kind: "odds", afterPercent: 102.067, key: "rise:result" },
      { kind: "locked", holderName: "Lee", cause: "take", key: "lock" },
    ]);
  });

  it("keeps a missed roll result when there is no increase for that gift", () => {
    const stages = getRoomTakeStages(snapshot, [
      publicEvent("off", "DEFENSE_ROLLED", { giftId: "lamp", probability: 0.2, hit: false }),
      publicEvent("rise", "LOCK_ODDS_CHANGED", { giftId: "puzzle", before: 10, after: 11, trigger: "successful-player-take" }),
    ]);
    expect(stages).toStrictEqual([
      { kind: "roll", key: "off", giftName: "Lamp", oddsPercent: 20 },
      { kind: "roll-result", key: "off:result", giftName: "Lamp" },
      { kind: "increase", key: "rise", giftName: "Puzzle", beforePercent: 10, afterPercent: 11 },
      { kind: "odds", key: "rise:result", giftName: "Puzzle", afterPercent: 11 },
    ]);
  });

  it("holds the accepted swap before the increase without rolling defense again", () => {
    const stages = getRoomTakeStages(snapshot, [
      publicEvent("allow", "DEFENSIVE_DECISION_RESOLVED", { targetGiftId: "lamp", defenderId: "lee", choice: "allow" }),
      publicEvent("swap", "SWAP_COMPLETED", { targetGiftId: "lamp" }),
      publicEvent("rise", "LOCK_ODDS_CHANGED", { giftId: "lamp", before: 12, after: 13, trigger: "successful-player-take" }),
    ]);
    expect(stages).toStrictEqual([
      { kind: "swap-allowed", key: "allow", giftName: "Lamp", defenderName: "Lee" },
      { kind: "increase", key: "rise", giftName: "Lamp", beforePercent: 12, afterPercent: 13 },
      { kind: "odds", key: "rise:result", giftName: "Lamp", afterPercent: 13 },
    ]);
  });

  it("shows odds and a take lock after an ordinary host trade with no defensive stage", () => {
    const stages = getRoomTakeStages(snapshot, [
      publicEvent("trade", "SWAP_COMPLETED", { targetGiftId: "lamp", target: { kind: "host", giftId: "lamp" } }),
      publicEvent("rise", "LOCK_ODDS_CHANGED", {
        giftId: "lamp", before: 90, after: 100.5, increase: 10.5, sample: 0.375, trigger: "successful-host-take",
      }),
      publicEvent("lock", "GIFT_LOCKED", { giftId: "lamp", playerId: "lee", cause: "take" }),
    ]);
    expect(stages).toMatchObject([
      { kind: "host-trade", key: "rise:trade", giftName: "Lamp" },
      { kind: "increase", key: "rise", beforePercent: 90, afterPercent: 100.5, increasePoints: 10.5, increaseRange: { min: 6, max: 18 } },
      { kind: "odds", key: "rise:result", afterPercent: 100.5 },
      { kind: "locked", key: "lock", cause: "take", holderName: "Lee" },
    ]);
  });

  it("keeps the resulting percentage off the board until the final odds reveal", () => {
    const [increase, odds] = getRoomTakeStages(snapshot, [
      publicEvent("rise", "LOCK_ODDS_CHANGED", { giftId: "lamp", before: 40, after: 52.5, trigger: "successful-player-take" }),
    ]);
    const increaseCard = renderToStaticMarkup(createElement(BoardTakeMoment, { stage: increase! }));
    expect(increaseCard).toContain("+12.5 percentage points");
    expect(increaseCard).not.toContain("52.5%");
    const oddsCard = renderToStaticMarkup(createElement(BoardTakeMoment, { stage: odds! }));
    expect(oddsCard).toContain("52.5%");
  });

  it("recovers the possible increase range from the committed sample", () => {
    const stages = getRoomTakeStages(snapshot, [
      publicEvent("rise", "LOCK_ODDS_CHANGED", {
        giftId: "lamp", before: 90, after: 100.5, increase: 10.5, sample: 0.375, trigger: "successful-player-take",
      }),
    ]);
    expect(stages[0]).toMatchObject({ kind: "increase", increasePoints: 10.5, increaseRange: { min: 6, max: 18 } });
    expect(stages[1]).toMatchObject({ kind: "odds", afterPercent: 100.5 });
  });

  it.each([undefined, NaN, 1, -0.01])("keeps the committed odds without guessing a range when the recorded sample is %s", (sample) => {
    const [stage] = getRoomTakeStages(snapshot, [
      publicEvent("rise", "LOCK_ODDS_CHANGED", {
        giftId: "lamp", before: 12, after: 13, sample, trigger: "successful-player-take",
      }),
    ]);
    expect(stage).toMatchObject({ kind: "increase", beforePercent: 12, afterPercent: 13 });
    expect(stage).not.toHaveProperty("increaseRange");
  });

  it("animates a committed zero change before revealing 0.0 points and 0.0% odds", () => {
    const [roll, result, increase, odds] = getRoomTakeStages(snapshot, [
      publicEvent("roll", "DEFENSE_ROLLED", { giftId: "lamp", probability: 0, hit: false }),
      publicEvent("rise", "LOCK_ODDS_CHANGED", {
        giftId: "lamp", before: 0, after: 0, increase: 0, sample: 0.4, trigger: "successful-player-take",
      }),
    ]);
    expect(roll).toMatchObject({ kind: "roll", oddsPercent: 0 });
    expect(result).toMatchObject({ kind: "roll-result" });
    expect(increase).toMatchObject({ kind: "increase", increasePoints: 0 });
    expect(increase).not.toHaveProperty("increaseRange");
    const rolling = renderToStaticMarkup(createElement(BoardTakeMoment, { stage: increase!, animationEndsAt: Date.now() + 2000 }));
    expect(rolling).toContain('data-room-odds-roll="rolling"');
    expect(rolling).toContain("board-take__increase-pulse");
    expect(rolling).not.toContain("percentage points");
    expect(renderToStaticMarkup(createElement(BoardTakeMoment, { stage: increase! }))).toContain(">0.0 percentage points</span>");
    expect(renderToStaticMarkup(createElement(BoardTakeMoment, { stage: odds! }))).toContain(">0.0%</strong>");
  });

  it("uses the real numerical roll range when the new odds increase from zero", () => {
    const [increase, odds] = getRoomTakeStages(snapshot, [
      publicEvent("rise", "LOCK_ODDS_CHANGED", {
        giftId: "lamp", before: 0, after: 3, increase: 3, sample: 0.25, trigger: "successful-player-take",
      }),
    ]);
    expect(increase).toMatchObject({ kind: "increase", beforePercent: 0, afterPercent: 3, increaseRange: { min: 2, max: 6 } });
    const rolling = renderToStaticMarkup(createElement(BoardTakeMoment, { stage: increase!, animationEndsAt: Date.now() + 2000 }));
    expect(rolling).toMatch(/\+[2-6]\.\d percentage points/);
    expect(rolling).not.toContain("board-take__increase-pulse");
    expect(odds).toMatchObject({ kind: "odds", afterPercent: 3 });
  });

  it("shows all committed locks and skips box trades and turn cooldowns", () => {
    const stages = getRoomTakeStages(snapshot, [
      publicEvent("accept", "DEFENSIVE_DECISION_RESOLVED", { targetGiftId: "lamp", choice: "lock" }),
      publicEvent("lock", "GIFT_LOCKED", { giftId: "lamp", cause: "defensive", playerId: "lee" }),
      publicEvent("extra", "GIFT_LOCKED", { giftId: "lamp", cause: "cycle", playerId: "lee" }),
      publicEvent("pass", "GIFT_LOCKED", { giftId: "lamp", cause: "pass", playerId: "lee" }),
      publicEvent("cooldown", "LOCK_ODDS_CHANGED", { giftId: "lamp", before: 17, after: 15, trigger: "turn-carryover" }),
      publicEvent("box", "SWAP_COMPLETED", { targetGiftId: "red", target: { kind: "host", giftId: "red" } }),
    ]);
    expect(stages).toMatchObject([
      { kind: "locked", cause: "defensive", key: "lock" },
      { kind: "locked", cause: "cycle", key: "extra" },
      { kind: "locked", cause: "pass", key: "pass" },
    ]);
  });
});
