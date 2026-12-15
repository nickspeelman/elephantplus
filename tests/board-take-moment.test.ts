import { describe, expect, it } from "vitest";
import { getRoomTakeStages } from "../src/ui/BoardTakeMoment";
import { normalizePublicEvent, normalizeSnapshot, type JsonRecord } from "../src/ui/model";

const snapshot = normalizeSnapshot({
  gameId: "game",
  phase: "round3",
  players: [{ id: "lee", name: "Lee", pronouns: "they/them" }],
  gifts: [{ id: "lamp", name: "Lamp" }, { id: "red", kind: "box", name: "Mystery Box Red" }],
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

  it("keeps the committed outcome order and preserves exact take odds for display", () => {
    const stages = getRoomTakeStages(snapshot, [
      publicEvent("off", "DEFENSE_ROLLED", { giftId: "lamp", probability: 0.895, hit: false }),
      publicEvent("swap", "SWAP_COMPLETED", { targetGiftId: "lamp" }),
      publicEvent("rise", "LOCK_ODDS_CHANGED", { giftId: "lamp", before: 89.5, after: 102.067, trigger: "successful-player-take" }),
      publicEvent("lock", "GIFT_LOCKED", { giftId: "lamp", playerId: "lee", cause: "take" }),
    ]);
    expect(stages).toMatchObject([
      { kind: "roll", key: "off" },
      { kind: "roll-result", key: "off:result" },
      { kind: "increase", beforePercent: 89.5, afterPercent: 102.067, key: "rise" },
      { kind: "odds", afterPercent: 102.067, key: "rise:result" },
      { kind: "locked", holderName: "Lee", cause: "take", key: "lock" },
    ]);
  });

  it("shows all committed locks and skips trades and turn cooldowns", () => {
    const stages = getRoomTakeStages(snapshot, [
      publicEvent("accept", "DEFENSIVE_DECISION_RESOLVED", { targetGiftId: "lamp", choice: "lock" }),
      publicEvent("lock", "GIFT_LOCKED", { giftId: "lamp", cause: "defensive", playerId: "lee" }),
      publicEvent("extra", "GIFT_LOCKED", { giftId: "lamp", cause: "cycle", playerId: "lee" }),
      publicEvent("pass", "GIFT_LOCKED", { giftId: "lamp", cause: "pass", playerId: "lee" }),
      publicEvent("cooldown", "LOCK_ODDS_CHANGED", { giftId: "lamp", before: 17, after: 15, trigger: "turn-carryover" }),
      publicEvent("trade", "SWAP_COMPLETED", { targetGiftId: "lamp", target: { kind: "host", giftId: "lamp" } }),
      publicEvent("box", "SWAP_COMPLETED", { targetGiftId: "red", target: { kind: "player", giftId: "red" } }),
    ]);
    expect(stages).toMatchObject([
      { kind: "locked", cause: "defensive", key: "lock" },
      { kind: "locked", cause: "cycle", key: "extra" },
      { kind: "locked", cause: "pass", key: "pass" },
    ]);
  });
});
