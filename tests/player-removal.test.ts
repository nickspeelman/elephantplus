import { describe, expect, it } from "vitest";
import {
  applyGameCommand,
  applyPoolCommand,
  buildReplayProjection,
  createGame,
  getPublicProjection,
  giftOfPlayer,
  joinPlayer,
  replayEvents,
  SequenceIds,
  SequenceRandom,
  TestClock,
  type EngineContext,
  type EventDraft,
  type GameCommand,
  type GameState,
} from "../src/engine";

function fixture() {
  const clock = new TestClock("2026-12-12T18:00:00.000Z");
  const context: EngineContext = { clock, random: new SequenceRandom([], 0.99), ids: new SequenceIds() };
  const events: EventDraft[] = [];
  let state: GameState;
  let nextCommand = 0;
  function save(result: { state: GameState; events: EventDraft[] }) {
    state = result.state;
    events.push(...result.events);
    clock.advance(1_000);
    return result.events;
  }
  function command(type: GameCommand["type"], payload: Record<string, unknown> = {}) {
    return save(applyGameCommand(state, { type, ...payload, commandId: `command-${++nextCommand}`, expectedVersion: state.version } as GameCommand, context));
  }
  function join(displayName: string) {
    save(joinPlayer(state, { commandId: `command-${++nextCommand}`, displayName, pronouns: "they/them" }, context));
    return state.playerOrder.at(-1)!;
  }
  function openGift(name: string) {
    const giftId = Object.keys(state.holderByGift).find(id => state.holderByGift[id]?.kind === "wrapped");
    command("CONFIRM_OPENING", { giftId, revealedName: name });
    return giftId!;
  }
  function startRound2() {
    command("START_OPENING");
    for (const seat of state.playerOrder) openGift(`Gift of ${seat}`);
    command("START_ROUND_2");
  }
  function startRound3() {
    startRound2();
    while (state.round2?.turn) command("ROUND_2_PASS");
    command("START_ROUND_3");
  }
  function pick(playerId: string, targetPlayerId: string) {
    return save(applyPoolCommand(state, {
      type: "SET_POOL_PICK",
      commandId: `command-${++nextCommand}`,
      expectedPoolRevision: state.pool.revision,
      playerId,
      targetPlayerId,
      slotId: state.pool.slotsByPlayer[playerId]![0]!.id,
    }, context));
  }
  save(createGame({ gameId: "removal", code: "REMOVE", commandId: "create" }, context));
  const playerIds = ["Maya", "Lee", "Jo", "Pat"].map(join);
  command("SET_BOX_ASSIGNMENT", { zonkColor: "red" });
  return { get state() { return state; }, context, playerIds, join, command, openGift, pick, startRound2, startRound3, events };
}

function hostSlot(playerId: string) {
  return { kind: "host", slotId: `host-removed-${playerId}` } as const;
}

describe("host player removal", () => {
  it("keeps a lobby tombstone, allows the name to be reused, and never reuses its seat pseudonym", () => {
    const f = fixture();
    const [maya] = f.playerIds;
    f.command("REMOVE_PLAYER", { playerId: maya });
    expect(f.state.playerOrder).not.toContain(maya);
    expect(f.state.players[maya]).toMatchObject({ displayName: "Maya", removedAt: expect.any(String), pseudonym: "seat-1" });
    const newMaya = f.join("maya");
    expect(f.state.players[newMaya]?.pseudonym).toBe("seat-5");
    expect(() => f.command("REMOVE_PLAYER", { playerId: maya })).toThrowError(expect.objectContaining({ code: "PLAYER_NOT_FOUND" }));
    expect(replayEvents(f.events)).toEqual(buildReplayProjection(f.state));
  });

  it("reports the set-aside gift for a departed opener and sends an already opened gift to the host", () => {
    const f = fixture();
    f.command("START_OPENING");
    const [first, second, third] = f.state.opening!.order;
    const canceled = f.command("REMOVE_PLAYER", { playerId: first });
    expect(canceled).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "PLAYER_REMOVED", data: expect.objectContaining({ playerId: first, retiredWrappedNumber: 4 }) }),
      expect.objectContaining({ type: "DECISION_CANCELED", decidingPlayerId: first }),
    ]));
    expect(f.state.opening?.called?.playerId).toBe(second);
    const lamp = f.openGift("Lamp");
    f.command("REMOVE_PLAYER", { playerId: second });
    expect(f.state.holderByGift[lamp]).toEqual(hostSlot(second));
    expect(f.state.opening?.called?.playerId).toBe(third);
    f.openGift("Puzzle");
    f.openGift("Blanket");
    expect(getPublicProjection(f.state).roundDivider).toMatchObject({ nextRound: 2 });
    expect(replayEvents(f.events)).toEqual(buildReplayProjection(f.state));
  });

  it("clears the shield when its holder departs and advances past a departed scheduled turn", () => {
    const f = fixture();
    f.startRound2();
    const [first, second, third] = f.state.round2!.order;
    const shield = giftOfPlayer(f.state, first)!;
    f.command("ROUND_2_PASS");
    expect(f.state.round2?.shieldGiftId).toBe(shield);
    const events = f.command("REMOVE_PLAYER", { playerId: first });
    expect(events.some(event => event.type === "SHIELD_CLEARED")).toBe(true);
    expect(f.state.round2?.turn?.actorId).toBe(second);
    expect(f.state.holderByGift[shield]).toEqual(hostSlot(first));
    expect(f.state.round2?.turn?.decision.legalGiftIds).not.toContain(shield);
    const decided = f.state.round2!.turn!.decision;
    const next = f.command("REMOVE_PLAYER", { playerId: second });
    expect(next).toEqual(expect.arrayContaining([expect.objectContaining({ type: "DECISION_CANCELED", decisionId: decided.id })]));
    expect(f.state.round2?.turn?.scheduledPlayerId).toBe(third);
    expect(f.state.round2?.order[f.state.round2.cursor]).toBe(third);
    expect(replayEvents(f.events)).toEqual(buildReplayProjection(f.state));
  });

  it("cancels a departed defender's offer, invalidates both sides of their ballots, and allows a normal host trade", () => {
    const f = fixture();
    f.startRound3();
    const [attacker, defender, bettor] = f.playerIds;
    f.pick(defender, bettor);
    f.pick(bettor, defender);
    f.context.random = new SequenceRandom([0, 0], 0.99);
    f.command("DRAW_ROUND_3");
    const leavingGift = giftOfPlayer(f.state, defender)!;
    f.command("ROUND_3_TAKE", { target: { kind: "player", playerId: defender } });
    const defense = f.state.round3?.turn?.pendingDefense;
    expect(defense).toMatchObject({ attackerId: attacker, defenderId: defender });
    const poolRevision = f.state.pool.revision;
    const removed = f.command("REMOVE_PLAYER", { playerId: defender });
    expect(removed.filter(event => event.type === "POOL_PICK_INVALIDATED")).toHaveLength(2);
    expect(removed.some(event => event.type === "DEFENSE_ROLLED")).toBe(false);
    expect(removed).toEqual(expect.arrayContaining([expect.objectContaining({ type: "DECISION_CANCELED", decisionId: defense?.id })]));
    expect(f.state.pool.revision).toBe(poolRevision + 1);
    expect(f.state.pool.slotsByPlayer[defender]?.[0]?.targetPlayerId).toBeUndefined();
    expect(f.state.pool.slotsByPlayer[bettor]?.[0]?.targetPlayerId).toBeUndefined();
    expect(f.state.round3?.pending).not.toContain(defender);
    expect(f.state.round3?.turn?.decision).toMatchObject({
      actorId: attacker,
      legalTargets: expect.arrayContaining([expect.objectContaining({
        target: { ...hostSlot(defender), giftId: leavingGift }, defensiveOfferProbability: 0, takeLockProbabilityIfSwapGoesThrough: 0,
      })]),
    });
    const priorHeld = giftOfPlayer(f.state, attacker)!;
    const traded = f.command("ROUND_3_TAKE", { target: hostSlot(defender) });
    expect(traded.some(event => event.type === "DEFENSE_ROLLED")).toBe(false);
    expect(traded.some(event => event.type === "LOCK_ODDS_CHANGED" && event.data.trigger === "successful-player-take")).toBe(false);
    expect(f.state.holderByGift[priorHeld]).toEqual(hostSlot(defender));
    expect(giftOfPlayer(f.state, attacker)).toBe(leavingGift);
    expect(replayEvents(f.events)).toEqual(buildReplayProjection(f.state));
  });

  it("returns a locked player's gift to circulation and reserves original slots for the pool prize", () => {
    const f = fixture();
    f.startRound3();
    const [departing, eventualZonk, picker] = f.playerIds;
    f.pick(picker, eventualZonk);
    f.context.random = new SequenceRandom([], 0);
    f.command("DRAW_ROUND_3");
    const giftId = giftOfPlayer(f.state, departing)!;
    f.command("PASS_AND_LOCK");
    expect(f.state.gifts[giftId]).toMatchObject({ lock: { locked: true, cause: "pass" } });
    const removed = f.command("REMOVE_PLAYER", { playerId: departing });
    expect(removed).toEqual(expect.arrayContaining([expect.objectContaining({
      type: "PLAYER_REMOVED", data: expect.objectContaining({ releasedLock: expect.objectContaining({ cause: "pass" }) }),
    })]));
    expect(f.state.gifts[giftId]).toMatchObject({ lock: { locked: false } });
    expect(f.state.holderByGift[giftId]).toEqual(hostSlot(departing));
    f.command("DRAW_ROUND_3");
    f.command("ROUND_3_TAKE", { target: { kind: "host", slotId: "host-a" } });
    while (f.state.phase === "round3") {
      f.command("DRAW_ROUND_3");
      f.command("PASS_AND_LOCK");
    }
    f.command("REVEAL_BOXES");
    expect(f.state.settlement?.poolWinnerId).toBe(picker);
    expect(() => f.command("CHOOSE_HOST_PRIZE", hostSlot(departing))).toThrowError(expect.objectContaining({ code: "INVALID_PRIZE_SLOT" }));
    f.command("CHOOSE_HOST_PRIZE", { slotId: "host-b" });
    expect(replayEvents(f.events)).toEqual(buildReplayProjection(f.state));
  });

  it("preserves a committed defensive roll when an unrelated player departs", () => {
    const f = fixture();
    f.startRound3();
    const [attacker, defender, other] = f.playerIds;
    f.context.random = new SequenceRandom([0, 0], 0.99);
    f.command("DRAW_ROUND_3");
    f.command("ROUND_3_TAKE", { target: { kind: "player", playerId: defender } });
    const defense = structuredClone(f.state.round3?.turn?.pendingDefense);
    expect(defense).toMatchObject({ attackerId: attacker, defenderId: defender });
    const removed = f.command("REMOVE_PLAYER", { playerId: other });
    expect(f.state.round3?.turn?.pendingDefense).toEqual(defense);
    expect(removed.some(event => event.type === "DEFENSE_ROLLED" || event.type === "DECISION_CANCELED")).toBe(false);
    f.command("RESOLVE_DEFENSE", { choice: "allow" });
    expect(f.state.round3?.turn?.decision?.actorId).toBe(defender);
    expect(replayEvents(f.events)).toEqual(buildReplayProjection(f.state));
  });
});
