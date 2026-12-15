import { describe, expect, it, vi } from "vitest";
import type { GameState } from "../src/shared/domain";
import {
  deriveGameAnalytics,
  type AnalyticsEvent,
} from "../src/worker/analytics";
import { reconcileRound2Ledger } from "../src/worker/reconcile";

function event(
  sequence: number,
  timestamp: string,
  type: string,
  values: Partial<AnalyticsEvent> = {},
): AnalyticsEvent {
  return {
    eventId: `event-${sequence}`,
    sessionSequence: sequence,
    timestamp,
    type,
    phase: type.startsWith("ROUND_2") ? "round2" : "round3",
    data: {},
    ...values,
  };
}

function analyticsState(playerOrder = ["A", "B", "C"]): GameState {
  return {
    gameId: "game",
    code: "TEST",
    rulesVersion: "1.0",
    schemaVersion: 1,
    version: 1,
    phase: "finished",
    createdAt: "2026-12-10T17:00:00.000Z",
    phaseStartedAt: "2026-12-10T18:12:00.000Z",
    rosterFrozen: true,
    pauses: [{
      startedAt: "2026-12-10T18:04:00.000Z",
      endedAt: "2026-12-10T18:06:00.000Z",
    }],
    players: Object.fromEntries(playerOrder.map((id) => [id, {
      id,
      pseudonym: `seat-${id}`,
      displayName: id,
      normalizedName: id.toLocaleLowerCase(),
      pronouns: "they/them",
      joinedAt: "2026-12-10T17:00:00.000Z",
      tokens: 0,
      poolSlotCount: 1,
      status: id === "C" ? "trading" : "locked",
      knownBoxes: [],
      photoRevision: 0,
    }])),
    playerOrder,
    gifts: {},
    holderByGift: {},
    boxContents: { red: "good", blue: "zonk" },
    round3: {
      startedAt: "2026-12-10T18:00:00.000Z",
      cycle: 1,
      pending: [],
      drawnThisCycle: [],
      lastDecisionAt: {},
    },
    pool: {
      revision: 1,
      status: "frozen",
      slotsByPlayer: {},
      nextSequence: 1,
      openedAt: "2026-12-10T18:00:00.000Z",
      closedAt: "2026-12-10T18:12:00.000Z",
    },
  };
}

describe("postgame analytics", () => {
  it("derives waits, prompt timing, zero chains, transfers, locks, spectator time, pool activity, and forced actions", () => {
    const events: AnalyticsEvent[] = [
      event(1, "2026-12-10T17:50:00.000Z", "ROUND_2_TURN_STARTED", {
        phase: "round2", chainId: "r2-zero", scheduledPlayerId: "C",
      }),
      event(2, "2026-12-10T17:50:00.000Z", "DECISION_OFFERED", {
        phase: "round2", chainId: "r2-zero", decisionId: "forced", decidingPlayerId: "C",
        data: { round: 2, actorId: "C", forcedEnd: true },
      }),
      event(3, "2026-12-10T17:50:00.000Z", "DECISION_RESOLVED", {
        phase: "round2", chainId: "r2-zero", decisionId: "forced", decidingPlayerId: "C",
        data: { round: 2, actorId: "C", action: "forced-zero-tokens" },
      }),
      event(4, "2026-12-10T17:50:00.000Z", "ROUND_2_TURN_ENDED", {
        phase: "round2", chainId: "r2-zero", scheduledPlayerId: "C",
      }),
      event(5, "2026-12-10T18:00:00.000Z", "ROUND_3_STARTED"),
      event(6, "2026-12-10T18:00:00.000Z", "INITIATIVE_DRAWN", {
        chainId: "c1", scheduledPlayerId: "A",
      }),
      event(7, "2026-12-10T18:01:00.000Z", "DECISION_OFFERED", {
        chainId: "c1", decisionId: "d1", decidingPlayerId: "A",
        data: { round: 3, actorId: "A" },
      }),
      event(8, "2026-12-10T18:03:00.000Z", "TAKE_ATTEMPTED", {
        chainId: "c1", decisionId: "d1", decidingPlayerId: "A",
        data: { attackerId: "A", targetGiftId: "gB" },
      }),
      event(9, "2026-12-10T18:03:00.000Z", "SWAP_COMPLETED", {
        chainId: "c1", decisionId: "d1", scheduledPlayerId: "A",
        data: {
          attackerId: "A",
          displacedPlayerId: "B",
          targetGiftId: "gB",
          handedGiftId: "gA",
        },
      }),
      event(10, "2026-12-10T18:04:00.000Z", "ROUND_3_TURN_ENDED", {
        chainId: "c1", scheduledPlayerId: "A",
      }),
      event(11, "2026-12-10T18:06:00.000Z", "INITIATIVE_DRAWN", {
        chainId: "c2", scheduledPlayerId: "B",
      }),
      event(12, "2026-12-10T18:07:00.000Z", "DECISION_OFFERED", {
        chainId: "c2", decisionId: "d2", decidingPlayerId: "B",
        data: { round: 3, actorId: "B" },
      }),
      event(13, "2026-12-10T18:08:00.000Z", "DECISION_RESOLVED", {
        chainId: "c2", decisionId: "d2", decidingPlayerId: "B",
        data: { round: 3, actorId: "B", action: "pass-and-lock" },
      }),
      event(14, "2026-12-10T18:08:00.000Z", "GIFT_LOCKED", {
        chainId: "c2", affectedPlayerId: "B", affectedGiftId: "gA",
        data: { playerId: "B", giftId: "gA", cause: "pass" },
      }),
      event(15, "2026-12-10T18:08:00.000Z", "ROUND_3_TURN_ENDED", {
        chainId: "c2", scheduledPlayerId: "B",
      }),
      event(16, "2026-12-10T18:09:00.000Z", "POOL_PICK_CHANGED", {
        phase: "round3", affectedPlayerId: "B",
        data: { bettorId: "B", slotIndex: 0, targetPlayerId: "C" },
      }),
      event(17, "2026-12-10T18:09:00.000Z", "INITIATIVE_DRAWN", {
        chainId: "c3", scheduledPlayerId: "A",
      }),
      event(18, "2026-12-10T18:09:00.000Z", "DECISION_OFFERED", {
        chainId: "c3", decisionId: "d3", decidingPlayerId: "A",
        data: { round: 3, actorId: "A" },
      }),
      event(19, "2026-12-10T18:10:00.000Z", "DECISION_RESOLVED", {
        chainId: "c3", decisionId: "d3", decidingPlayerId: "A",
        data: { round: 3, actorId: "A", action: "pass-and-lock" },
      }),
      event(20, "2026-12-10T18:10:00.000Z", "GIFT_LOCKED", {
        chainId: "c3", affectedPlayerId: "A", affectedGiftId: "gB",
        data: { playerId: "A", giftId: "gB", cause: "pass" },
      }),
      event(21, "2026-12-10T18:10:00.000Z", "ROUND_3_TURN_ENDED", {
        chainId: "c3", scheduledPlayerId: "A",
      }),
      event(22, "2026-12-10T18:12:00.000Z", "EXCHANGE_CLOSED", { phase: "reveal" }),
    ];

    const analytics = deriveGameAnalytics(events, analyticsState());

    expect(analytics.decisionsByPlayer.A.firstDecisionWaitMilliseconds).toBe(3 * 60_000);
    expect(analytics.decisionsByPlayer.A.subsequentActiveGaps).toEqual([expect.objectContaining({
      activeMilliseconds: 5 * 60_000,
      endingDecisionKind: "pass-and-lock",
    })]);
    expect(analytics.decisionsByPlayer.B.firstDecisionWaitMilliseconds).toBe(6 * 60_000);
    expect(analytics.decisionsByPlayer.C.firstDecisionAt).toBeUndefined();
    expect(analytics.decisionsByPlayer.C.terminalActiveGapMilliseconds).toBe(10 * 60_000);
    expect(analytics.decisionsByPlayer.C.terminalGapIsCensored).toBe(true);

    expect(analytics.promptToResolution.find(prompt => prompt.decisionId === "d1")).toEqual(expect.objectContaining({
      wallMilliseconds: 2 * 60_000,
      activeMilliseconds: 2 * 60_000,
      resolutionEventType: "TAKE_ATTEMPTED",
    }));

    expect(analytics.chains.map(chain => [chain.chainId, chain.successfulSwapCount])).toEqual([
      ["r2-zero", 0],
      ["c1", 1],
      ["c2", 0],
      ["c3", 0],
    ]);
    expect(analytics.transfers.totals).toEqual({ deliberateTakes: 1, passiveHandoffs: 1 });
    expect(analytics.transfers.byGift.gB.deliberateTakes).toBe(1);
    expect(analytics.transfers.byGift.gA.passiveHandoffs).toBe(1);

    expect(analytics.locks.find(lock => lock.playerId === "B")).toEqual(expect.objectContaining({
      cause: "pass",
      activeMillisecondsFromRound3Start: 6 * 60_000,
    }));
    expect(analytics.earlyExitSpectatorTime.find(exit => exit.playerId === "B")).toEqual(expect.objectContaining({
      spectatorWallMilliseconds: 4 * 60_000,
      spectatorActiveMilliseconds: 4 * 60_000,
    }));
    expect(analytics.postExitPoolActivity).toEqual(expect.objectContaining({
      totalEdits: 1,
      byPlayer: { B: 1 },
    }));
    expect(analytics.forcedActions).toEqual(expect.objectContaining({
      total: 1,
      byReason: { "forced-zero-tokens": 1 },
    }));
  });

  it("counts a defensive reply for the defender and a blocked take for the attacker without a swap", () => {
    const state = analyticsState(["A", "B"]);
    state.pauses = [];
    state.pool.closedAt = "2026-12-10T18:04:00.000Z";
    const events: AnalyticsEvent[] = [
      event(1, "2026-12-10T18:00:00.000Z", "ROUND_3_STARTED"),
      event(2, "2026-12-10T18:00:00.000Z", "INITIATIVE_DRAWN", { chainId: "c1", scheduledPlayerId: "A" }),
      event(3, "2026-12-10T18:01:00.000Z", "DECISION_OFFERED", {
        chainId: "c1", decisionId: "take", decidingPlayerId: "A", data: { round: 3, actorId: "A" },
      }),
      event(4, "2026-12-10T18:01:30.000Z", "TAKE_ATTEMPTED", {
        chainId: "c1", decisionId: "take", decidingPlayerId: "A", data: { attackerId: "A" },
      }),
      event(5, "2026-12-10T18:02:00.000Z", "DEFENSIVE_DECISION_OFFERED", {
        chainId: "c1", decisionId: "defense", decidingPlayerId: "B",
        data: { attackerId: "A", defenderId: "B" },
      }),
      event(6, "2026-12-10T18:03:00.000Z", "DEFENSIVE_DECISION_RESOLVED", {
        chainId: "c1", decisionId: "defense", decidingPlayerId: "B",
        data: { attackerId: "A", defenderId: "B", choice: "lock" },
      }),
      event(7, "2026-12-10T18:03:00.000Z", "GIFT_LOCKED", {
        chainId: "c1", affectedPlayerId: "B", affectedGiftId: "gB",
        data: { playerId: "B", giftId: "gB", cause: "defensive" },
      }),
      event(8, "2026-12-10T18:03:00.000Z", "DECISION_OFFERED", {
        chainId: "c1", decisionId: "pass", decidingPlayerId: "A", data: { round: 3, actorId: "A" },
      }),
      event(9, "2026-12-10T18:04:00.000Z", "DECISION_RESOLVED", {
        chainId: "c1", decisionId: "pass", decidingPlayerId: "A",
        data: { round: 3, actorId: "A", action: "pass-and-lock" },
      }),
      event(10, "2026-12-10T18:04:00.000Z", "GIFT_LOCKED", {
        chainId: "c1", affectedPlayerId: "A", affectedGiftId: "gA",
        data: { playerId: "A", giftId: "gA", cause: "pass" },
      }),
      event(11, "2026-12-10T18:04:00.000Z", "ROUND_3_TURN_ENDED", { chainId: "c1", scheduledPlayerId: "A" }),
      event(12, "2026-12-10T18:04:00.000Z", "EXCHANGE_CLOSED", { phase: "reveal" }),
    ];

    const analytics = deriveGameAnalytics(events, state);
    expect(analytics.decisionsByPlayer.A.qualifyingDecisions.map(decision => decision.kind)).toEqual([
      "blocked-take",
      "pass-and-lock",
    ]);
    expect(analytics.decisionsByPlayer.B.qualifyingDecisions.map(decision => decision.kind)).toEqual([
      "defensive-reply",
    ]);
    expect(analytics.promptToResolution.find(prompt => prompt.decisionId === "defense")).toEqual(expect.objectContaining({
      kind: "defensive-reply",
      playerId: "B",
      wallMilliseconds: 60_000,
    }));
    expect(analytics.chains[0]).toEqual(expect.objectContaining({
      chainId: "c1",
      successfulSwapCount: 0,
      completed: true,
    }));
  });

  it("excludes the entire undone action from analytics while keeping the original events", () => {
    const chainId = "chain";
    const decisionId = "decision";
    const events = [
      event(1, "2026-12-10T18:00:00.000Z", "ROUND_3_STARTED"),
      event(2, "2026-12-10T18:00:00.000Z", "INITIATIVE_DRAWN", { chainId, scheduledPlayerId: "A" }),
      event(3, "2026-12-10T18:01:00.000Z", "DECISION_OFFERED", { chainId, decisionId, decidingPlayerId: "A" }),
      event(4, "2026-12-10T18:02:00.000Z", "TAKE_ATTEMPTED", { chainId, decisionId, commandId: "mistake" }),
      event(5, "2026-12-10T18:02:00.000Z", "SWAP_COMPLETED", {
        chainId, decisionId, commandId: "mistake",
        data: { attackerId: "A", displacedPlayerId: "B", targetGiftId: "gB", handedGiftId: "gA" },
      }),
      event(6, "2026-12-10T18:02:00.000Z", "GIFT_LOCKED", {
        chainId, commandId: "mistake", data: { playerId: "A", giftId: "gB", cause: "take" },
      }),
      event(7, "2026-12-10T18:03:00.000Z", "HOST_ACTION_UNDONE", {
        commandId: "undo", data: { originalCommandId: "mistake", originalEventId: "event-4" },
      }),
      event(8, "2026-12-10T18:04:00.000Z", "DECISION_RESOLVED", {
        chainId, decisionId, commandId: "correction", data: { round: 3, actorId: "A", action: "pass-and-play" },
      }),
      event(9, "2026-12-10T18:04:00.000Z", "ROUND_3_TURN_ENDED", { chainId, commandId: "correction" }),
      event(10, "2026-12-10T18:12:00.000Z", "EXCHANGE_CLOSED"),
    ];
    const before = structuredClone(events);

    const analytics = deriveGameAnalytics(events, analyticsState());
    expect(analytics.transfers.totals).toEqual({ deliberateTakes: 0, passiveHandoffs: 0 });
    expect(analytics.locks).toEqual([]);
    expect(analytics.decisionsByPlayer.A.qualifyingDecisions).toEqual([
      expect.objectContaining({ kind: "pass-and-play", eventId: "event-8" }),
    ]);
    expect(analytics.promptToResolution[0]).toMatchObject({
      decisionId, resolutionEventType: "DECISION_RESOLVED", wallMilliseconds: 3 * 60_000,
    });
    expect(analytics.chains).toEqual([expect.objectContaining({ chainId, completed: true, successfulSwapCount: 0 })]);
    expect(events).toEqual(before);
  });

  it("reconciles Round 2 counts against the committed ledger after an undone swap", async () => {
    const records = [
      { command_id: "start", type: "ROUND_2_OPPORTUNITIES_CREDITED", data: { legalGiftIds: ["gift-a", "gift-b"] } },
      { command_id: "mistake", type: "ROUND_2_SWAP_COMPLETED", data: { targetGiftId: "gift-a" } },
      { command_id: "mistake", type: "ROUND_2_OPPORTUNITIES_CREDITED", data: { legalGiftIds: ["gift-b"] } },
      { command_id: "undo", type: "HOST_ACTION_UNDONE", data: { originalCommandId: "mistake" } },
      { command_id: "correction", type: "ROUND_2_SWAP_COMPLETED", data: { targetGiftId: "gift-b" } },
    ].map(({ command_id, type, data }) => ({ command_id, type, data_json: JSON.stringify(data) }));
    const bind = vi.fn(() => ({ all: async () => ({ results: records }) }));
    const database = { prepare: () => ({ bind }) } as unknown as D1Database;
    const state = analyticsState();
    state.gifts = {
      "gift-a": { id: "gift-a", kind: "ordinary", wrappedNumber: 1, photoRevision: 0, round2: { taken: 0, opportunities: 1 } },
      "gift-b": { id: "gift-b", kind: "ordinary", wrappedNumber: 2, photoRevision: 0, round2: { taken: 1, opportunities: 1 } },
    };

    await expect(reconcileRound2Ledger(database, state, [{
      type: "ROUND_2_RECONCILED",
      at: "2026-12-10T18:00:00.000Z",
      visibility: "public",
      commandId: "round-three",
      principal: { role: "host" },
      phase: "round3",
      data: {},
    }], records.length)).resolves.toBeUndefined();
    expect(bind).toHaveBeenCalledWith("game", "ROUND_2_OPPORTUNITIES_CREDITED", "ROUND_2_SWAP_COMPLETED", "HOST_ACTION_UNDONE", records.length);
  });
});
