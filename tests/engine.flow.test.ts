import { describe, expect, it } from "vitest";
import type { EngineContext, EventDraft, GameCommand, GameState, PlayerId } from "../src/engine";
import {
  RuleError,
  SequenceIds,
  SequenceRandom,
  TestClock,
  applyGameCommand,
  applyPoolCommand,
  buildReplayProjection,
  buildSecretReplayProjection,
  createGame,
  getHostProjection,
  getPlayerProjection,
  getPublicProjection,
  giftOfPlayer,
  joinPlayer,
  poolFavoritePlayerIds,
  replayEvents,
  replayEventsWithSecrets,
  undoLastHostAction,
} from "../src/engine";
import { hostControls, playerSnapshot } from "../src/worker/projection";
import { replayPool, verifyExportLedger } from "../src/worker/replay";

interface Fixture {
  state: GameState;
  context: EngineContext;
  clock: TestClock;
  events: EventDraft[];
  playerIds: PlayerId[];
  command(type: GameCommand["type"], values?: Record<string, unknown>): void;
}

function fixtureInRound2(playerCount = 3): Fixture {
  const clock = new TestClock("2026-12-10T18:00:00.000Z");
  const context: EngineContext = {
    clock,
    random: new SequenceRandom([], 0.5),
    ids: new SequenceIds(),
  };
  const events: EventDraft[] = [];
  let result = createGame({ gameId: "game-1", code: "ELPHNT", commandId: "create" }, context);
  let state = result.state;
  events.push(...result.events);
  result = applyGameCommand(state, {
    type: "SET_BOX_ASSIGNMENT",
    commandId: "set-boxes",
    expectedVersion: state.version,
    zonkColor: "red",
  }, context);
  state = result.state;
  events.push(...result.events);
  const playerIds: PlayerId[] = [];
  for (let index = 0; index < playerCount; index += 1) {
    result = joinPlayer(state, {
      commandId: `join-${index}`,
      displayName: `Player ${index + 1}`,
      pronouns: index % 2 ? "she/her" : "they/them",
    }, context);
    state = result.state;
    events.push(...result.events);
    playerIds.push(state.playerOrder[state.playerOrder.length - 1]!);
  }
  let commandIndex = 0;
  let fixture!: Fixture;
  const run = (type: GameCommand["type"], values: Record<string, unknown> = {}): void => {
    const command = {
      type,
      commandId: `command-${++commandIndex}`,
      expectedVersion: fixture.state.version,
      ...values,
    } as GameCommand;
    const applied = applyGameCommand(fixture.state, command, context);
    fixture.state = applied.state;
    state = fixture.state;
    events.push(...applied.events);
    clock.advance(1_000);
  };
  fixture = { state, context, clock, events, playerIds, command: run } as Fixture;
  run("START_OPENING");
  while (state.phase === "opening" && state.opening!.cursor < state.opening!.order.length) {
    const giftId = Object.values(state.gifts)
      .find(gift => gift.kind === "ordinary" && state.holderByGift[gift.id]?.kind === "wrapped")!.id;
    run("CONFIRM_OPENING", { giftId, revealedName: `Gift ${state.opening!.cursor + 1}` });
  }
  run("START_ROUND_2");
  fixture.state = state;
  return fixture;
}

function fixtureInRound3(playerCount = 3): Fixture {
  const fixture = fixtureInRound2(playerCount);
  while (fixture.state.phase === "round2" && fixture.state.round2?.turn) fixture.command("ROUND_2_PASS");
  fixture.command("START_ROUND_3");
  return fixture;
}

describe("ELEPHANT+ engine full flow", () => {
  it("replays an undone Round 2 swap, then a different recorded response", () => {
    const f = fixtureInRound2();
    const before = f.state;
    const targetGiftId = before.round2!.turn!.decision.legalGiftIds[0]!;
    const originalStart = f.events.length;
    f.command("ROUND_2_SWAP", { targetGiftId });
    const originalCommandId = f.events[originalStart]!.commandId;
    expect(f.state.holderByGift[targetGiftId]).not.toEqual(before.holderByGift[targetGiftId]);
    const undo = undoLastHostAction(f.state, {
      commandId: "undo-swap",
      expectedVersion: f.state.version,
    }, { originalCommandId, actionLabel: "swap", before, invalidatedPicks: [] }, f.context);
    const correction = undo.events[0]!;
    f.state = undo.state;
    f.events.push(...undo.events);
    f.command("ROUND_2_PASS");
    expect(replayEvents(f.events)).toEqual(buildReplayProjection(f.state));
    expect(f.state.holderByGift[targetGiftId]).toEqual(before.holderByGift[targetGiftId]);
    const tampered = structuredClone(f.events);
    tampered.find(event => event.type === "HOST_ACTION_UNDONE")!.data.originalCommandId = "start-round-2";
    expect(() => replayEvents(tampered)).toThrow(/latest undoable host action/);

    const exported = {
      game: { finalLedgerSequence: f.events.length },
      events: structuredClone(f.events).map((event, index) => ({
        ...event,
        eventId: index === originalStart ? correction.causationId : `event-${index + 1}`,
        sessionSequence: index + 1,
        timestamp: event.at,
        causationEventId: event.causationId,
      })),
      finalState: f.state,
      replayProjection: buildReplayProjection(f.state),
    };
    expect(verifyExportLedger(exported).poolMatches).toBe(true);
    const wrongEventId = exported.events[originalStart + 1]!.eventId;
    const exportedCorrection = exported.events.find(event => event.type === "HOST_ACTION_UNDONE")!;
    exportedCorrection.causationEventId = wrongEventId;
    exportedCorrection.data.originalEventId = wrongEventId;
    expect(() => verifyExportLedger(exported)).toThrow(/first event in the original command/);
  });

  it("replays a host correction without undoing the intervening private pool edit", () => {
    const f = fixtureInRound3(4);
    f.command("DRAW_ROUND_3");
    const actor = f.state.round3!.scheduledPlayerId!;
    const [earlyBettor, laterBettor, replacement] = f.playerIds.filter(id => id !== actor);
    const savePick = (bettorId: string, targetPlayerId: string, commandId: string): void => {
      const result = applyPoolCommand(f.state, {
        type: "SET_POOL_PICK",
        commandId,
        expectedPoolRevision: f.state.pool.revision,
        playerId: bettorId,
        slotId: f.state.pool.slotsByPlayer[bettorId]![0]!.id,
        targetPlayerId,
      }, f.context);
      f.state = result.state;
      f.events.push(...result.events);
      f.clock.advance(1_000);
    };
    savePick(earlyBettor!, actor, "first-pick");
    savePick(laterBettor!, actor, "second-pick");
    const before = f.state;
    const actionStart = f.events.length;
    f.command("PASS_AND_LOCK");
    const originalCommandId = f.events[actionStart]!.commandId;
    const invalidatedPicks = f.events.slice(actionStart).flatMap(event =>
      event.type === "POOL_PICK_INVALIDATED"
        ? [{ slotId: event.data.slotId as string, editSequence: event.data.editSequence as number }]
        : []);
    savePick(laterBettor!, replacement!, "replacement-pick");

    const undo = undoLastHostAction(f.state, {
      commandId: "undo-lock",
      expectedVersion: f.state.version,
    }, { originalCommandId, actionLabel: "pass and lock", before, invalidatedPicks }, f.context);
    const priorSlot = before.pool.slotsByPlayer[earlyBettor!]![0]!;
    const stream = [...f.events, ...undo.events];
    expect(replayEvents(stream)).toEqual(buildReplayProjection(undo.state));
    expect(replayPool(stream.map(({ type, data }) => ({ type, data })))).toMatchObject({
      [earlyBettor!]: [{ targetPlayerId: actor, prioritySequence: priorSlot.prioritySequence }],
      [laterBettor!]: [{ targetPlayerId: replacement }],
    });
    const tampered = structuredClone(stream);
    tampered.find(event => event.type === "POOL_PICK_RESTORED")!.data.prioritySequence = undo.state.pool.nextSequence;
    expect(() => replayEvents(tampered)).toThrow(/previously invalidated slot/);
  });

  it("replays reopening the pool when undo restores the last trading turn before reveal", () => {
    const f = fixtureInRound3(2);
    f.command("DRAW_ROUND_3");
    f.command("PASS_AND_LOCK");
    f.command("DRAW_ROUND_3");
    const before = f.state;
    const actionStart = f.events.length;
    f.command("PASS_AND_LOCK");
    expect(f.state.phase).toBe("reveal");
    expect(f.state.pool.status).toBe("frozen");

    const undo = undoLastHostAction(f.state, {
      commandId: "undo-exchange-close",
      expectedVersion: f.state.version,
    }, {
      originalCommandId: f.events[actionStart]!.commandId,
      actionLabel: "pass and lock",
      before,
      invalidatedPicks: [],
    }, f.context);
    expect(undo.state.phase).toBe("round3");
    expect(undo.state.pool.status).toBe("open");
    expect(undo.state.pool.revision).toBe(f.state.pool.revision + 1);
    expect(replayEvents([...f.events, ...undo.events])).toEqual(buildReplayProjection(undo.state));
  });

  it("requires an audited manual Mystery Box assignment without consuming game RNG", () => {
    const clock = new TestClock("2026-12-10T18:00:00.000Z");
    const random = new SequenceRandom([0.75], 0.5);
    const context: EngineContext = { clock, random, ids: new SequenceIds() };
    const events: EventDraft[] = [];
    let result = createGame({ gameId: "manual-boxes", code: "BOXSET", commandId: "create" }, context);
    let state = result.state;
    events.push(...result.events);

    expect(state.boxContents).toBeUndefined();
    expect(random.calls).toEqual([]);
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "MYSTERY_BOXES_CREATED", visibility: "secret" }),
    ]));
    expect(JSON.stringify(result.events.find(event => event.type === "MYSTERY_BOXES_CREATED")?.data)).not.toMatch(/good|zonk/);
    expect(getPublicProjection(state)).not.toHaveProperty("boxSetupAssigned");
    expect(getHostProjection(state)).toMatchObject({ boxSetupAssigned: false, boxContents: undefined });

    for (const [index, name] of ["Maya", "Lee"].entries()) {
      result = joinPlayer(state, {
        commandId: `join-box-${index}`,
        displayName: name,
        pronouns: index === 0 ? "she/her" : "they/them",
      }, context);
      state = result.state;
      events.push(...result.events);
    }
    expect(() => applyGameCommand(state, {
      type: "START_OPENING",
      commandId: "too-soon",
      expectedVersion: state.version,
    }, context)).toThrowError(expect.objectContaining({ code: "BOX_ASSIGNMENT_REQUIRED" }));

    const assign = (zonkColor: "red" | "blue", commandId: string): EventDraft[] => {
      const assigned = applyGameCommand(state, {
        type: "SET_BOX_ASSIGNMENT",
        commandId,
        expectedVersion: state.version,
        zonkColor,
      }, context);
      state = assigned.state;
      events.push(...assigned.events);
      return assigned.events;
    };
    const first = assign("red", "assign-red");
    expect(state.boxContents).toEqual({ red: "zonk", blue: "good" });
    expect(first).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "BOX_ASSIGNMENT_SET",
        visibility: "secret",
        data: { zonkColor: "red", previousZonkColor: undefined },
      }),
    ]));
    expect(getPublicProjection(state)).not.toHaveProperty("boxSetupAssigned");
    expect(getPlayerProjection(state, state.playerOrder[0]!)).not.toHaveProperty("boxSetupAssigned");
    expect(getHostProjection(state)).toMatchObject({ boxSetupAssigned: true, boxContents: undefined });

    const corrected = assign("blue", "correct-blue");
    expect(state.boxContents).toEqual({ red: "good", blue: "zonk" });
    expect(corrected.find(event => event.type === "BOX_ASSIGNMENT_SET")?.data).toEqual({
      zonkColor: "blue",
      previousZonkColor: "red",
    });
    expect(random.calls).toEqual([]);
    expect(replayEvents(events)).toEqual(buildReplayProjection(state));
    expect(replayEventsWithSecrets(events).secretProjection).toEqual(buildSecretReplayProjection(state));
    const tamperedArchivedSetup = structuredClone(events);
    const latestSetup = [...tamperedArchivedSetup].reverse().find(event => event.type === "BOX_ASSIGNMENT_SET")!;
    latestSetup.data.zonkColor = "red";
    expect(replayEvents(tamperedArchivedSetup)).toEqual(buildReplayProjection(state));
    expect(replayEventsWithSecrets(tamperedArchivedSetup).secretProjection)
      .not.toEqual(buildSecretReplayProjection(state));

    result = applyGameCommand(state, {
      type: "START_OPENING",
      commandId: "start-after-setup",
      expectedVersion: state.version,
    }, context);
    state = result.state;
    events.push(...result.events);
    expect(random.calls).toEqual(["opening-order:1"]);
    expect(() => applyGameCommand(state, {
      type: "SET_BOX_ASSIGNMENT",
      commandId: "late-correction",
      expectedVersion: state.version,
      zonkColor: "red",
    }, context)).toThrowError(expect.objectContaining({ code: "BOX_ASSIGNMENT_CLOSED" }));

    // Historical creation events introduced inventory and assignment together.
    const legacyCreate = structuredClone(events.slice(0, 3));
    const inventory = legacyCreate.find(event => event.type === "MYSTERY_BOXES_CREATED")!;
    inventory.type = "BOX_ASSIGNMENT_CREATED";
    inventory.data = { ...inventory.data, sample: 0.75, red: "good", blue: "zonk" };
    expect(replayEvents(legacyCreate)).toEqual(buildReplayProjection(createGame({
      gameId: "manual-boxes",
      code: "BOXSET",
      commandId: "create",
    }, { clock, random: new SequenceRandom(), ids: new SequenceIds() }).state));
  });

  it("requires names and pronouns, rejects folded duplicate names, and freezes the roster", () => {
    const clock = new TestClock("2026-12-10T18:00:00.000Z");
    const context = { clock, random: new SequenceRandom(), ids: new SequenceIds() };
    let state = createGame({ gameId: "g", code: "code", commandId: "c" }, context).state;
    expect(() => joinPlayer(state, { commandId: "blank", displayName: " ", pronouns: "they/them" }, context)).toThrowError(RuleError);
    state = joinPlayer(state, { commandId: "j1", displayName: " Maya ", pronouns: "she/her" }, context).state;
    expect(() => joinPlayer(state, { commandId: "j2", displayName: "maya", pronouns: "they/them" }, context)).toThrowError(/already/);
    state = joinPlayer(state, { commandId: "international-name", displayName: "Straße", pronouns: "they/them" }, context).state;
    expect(() => joinPlayer(state, { commandId: "case-folded-name", displayName: "STRASSE", pronouns: "they/them" }, context)).toThrowError(/already/);
    state = applyGameCommand(state, { type: "SET_BOX_ASSIGNMENT", commandId: "boxes", expectedVersion: state.version, zonkColor: "blue" }, context).state;
    state = applyGameCommand(state, { type: "START_OPENING", commandId: "start", expectedVersion: state.version }, context).state;
    expect(() => joinPlayer(state, { commandId: "late", displayName: "Lee", pronouns: "he/him" }, context)).toThrowError(/frozen/);
  });

  it("accepts a legacy saved lobby that already contains a valid assignment", () => {
    const context: EngineContext = {
      clock: new TestClock("2026-12-10T18:00:00.000Z"),
      random: new SequenceRandom([], 0.5),
      ids: new SequenceIds(),
    };
    let state = createGame({ gameId: "legacy-save", code: "LEGACY", commandId: "legacy-create" }, context).state;
    state.boxContents = { red: "good", blue: "zonk" };
    state = joinPlayer(state, { commandId: "legacy-join", displayName: "Lee", pronouns: "they/them" }, context).state;
    expect(() => applyGameCommand(state, {
      type: "START_OPENING",
      commandId: "legacy-opening",
      expectedVersion: state.version,
    }, context)).not.toThrow();
  });

  it("calls and advances opening slots automatically, including from a legacy uncalled slot", () => {
    const clock = new TestClock("2026-12-10T18:00:00.000Z");
    const context: EngineContext = {
      clock,
      random: new SequenceRandom([], 0.5),
      ids: new SequenceIds(),
    };
    let state = createGame({ gameId: "opening-game", code: "OPENER", commandId: "create" }, context).state;
    for (const displayName of ["Maya", "Lee", "Jo"]) {
      state = joinPlayer(state, { commandId: `join-${displayName}`, displayName, pronouns: "they/them" }, context).state;
    }
    const run = (command: { type: GameCommand["type"]; commandId: string; [key: string]: unknown }) => {
      const result = applyGameCommand(state, { ...command, expectedVersion: state.version } as GameCommand, context);
      state = result.state;
      return result.events;
    };
    run({ type: "SET_BOX_ASSIGNMENT", commandId: "boxes", zonkColor: "red" });
    const started = run({ type: "START_OPENING", commandId: "opening" });
    const [first, second, third] = state.opening!.order;
    const wrapped = Object.values(state.gifts).filter(gift => gift.kind === "ordinary");
    const [lamp, puzzle, blanket] = wrapped;
    expect(state.opening!.called).toMatchObject({ playerId: first, calledAt: clock.now() });
    expect(started.filter(event => event.type === "OPENING_CALLED")).toEqual([
      expect.objectContaining({ data: { playerId: first, orderIndex: 0 } }),
    ]);
    const firstDecision = state.opening!.called!;

    clock.advance(900);
    const confirmed = run({ type: "CONFIRM_OPENING", commandId: "lamp", giftId: lamp.id, revealedName: "Lamp" });
    expect(giftOfPlayer(state, first)).toBe(lamp.id);
    expect(confirmed.map(event => event.type)).toEqual(["GIFT_REVEALED", "OPENING_CONFIRMED", "OPENING_CALLED", "STATE_COMMITTED"]);
    expect(confirmed[1]).toMatchObject({ decisionId: firstDecision.decisionId, data: { calledAt: firstDecision.calledAt, confirmedAt: clock.now() } });
    expect(confirmed[2]).toMatchObject({ data: { playerId: second, orderIndex: 1 } });
    expect(state.opening!.called).toMatchObject({ playerId: second, calledAt: clock.now() });

    delete state.opening!.called;
    expect(hostControls(state)).toMatchObject({ decisionPlayerId: second, legalActions: ["CONFIRM_OPENING", "PAUSE_GAME"] });
    const resumed = run({ type: "CONFIRM_OPENING", commandId: "puzzle", giftId: puzzle.id, revealedName: "Puzzle" });
    expect(resumed.filter(event => event.type === "OPENING_CALLED").map(event => event.data.playerId)).toEqual([second, third]);
    expect(giftOfPlayer(state, second)).toBe(puzzle.id);
    expect(state.opening!.called).toMatchObject({ playerId: third });

    const finished = run({ type: "CONFIRM_OPENING", commandId: "blanket", giftId: blanket.id, revealedName: "Blanket" });
    expect(finished.some(event => event.type === "OPENING_CALLED")).toBe(false);
    expect(state.opening!.called).toBeUndefined();
    expect(getPublicProjection(state).roundDivider).toMatchObject({ nextRound: 2 });
  });

  it("derives a public Round 1 divider until the host starts Round 2", () => {
    const context: EngineContext = {
      clock: new TestClock("2026-12-10T18:00:00.000Z"),
      random: new SequenceRandom([], 0.5),
      ids: new SequenceIds(),
    };
    let state = createGame({ gameId: "divider-game", code: "DIVIDE", commandId: "create" }, context).state;
    state = joinPlayer(state, { commandId: "join", displayName: "Maya", pronouns: "she/her" }, context).state;
    const run = (command: { type: GameCommand["type"]; commandId: string; [key: string]: unknown }): void => {
      state = applyGameCommand(state, { ...command, expectedVersion: state.version } as GameCommand, context).state;
    };
    run({ type: "SET_BOX_ASSIGNMENT", commandId: "boxes", zonkColor: "red" });
    run({ type: "START_OPENING", commandId: "opening" });
    const giftId = Object.values(state.gifts).find(gift => gift.kind === "ordinary")!.id;
    run({ type: "CONFIRM_OPENING", commandId: "confirm", giftId, revealedName: "Lamp" });

    expect(getPublicProjection(state).roundDivider).toEqual({
      completedRound: 1,
      nextRound: 2,
      title: "Round 1 complete",
      message: "All gifts are open. The host will begin Round 2 when the room is ready.",
      hostAction: "START_ROUND_2",
    });
    expect(getHostProjection(state).hostPrompt).toMatchObject({ kind: "round-divider", hostAction: "START_ROUND_2" });
    expect(hostControls(state)).toMatchObject({ legalActions: ["START_ROUND_2", "PAUSE_GAME"] });

    run({ type: "START_ROUND_2", commandId: "round-2" });
    expect(getPublicProjection(state).roundDivider).not.toMatchObject({ hostAction: "START_ROUND_2" });
  });

  it("holds at the Round 2 divider and starts every Round 3 clock only on the host command", () => {
    const f = fixtureInRound2(3);
    while (f.state.round2?.turn) f.command("ROUND_2_PASS");

    expect(f.state.phase).toBe("round2");
    expect(f.state.round2?.completedAt).toBeDefined();
    expect(f.state.round2?.shieldGiftId).toBeUndefined();
    expect(f.state.round3).toBeUndefined();
    expect(f.state.pool.status).toBe("closed");
    expect(f.state.pool.openedAt).toBeUndefined();
    expect(f.events.some(event => event.type === "SHIELD_CLEARED")).toBe(true);
    expect(f.events.some(event => event.type === "ROUND_2_COMPLETED")).toBe(true);
    expect(getPublicProjection(f.state).roundDivider).toMatchObject({
      completedRound: 2,
      nextRound: 3,
      hostAction: "START_ROUND_3",
    });
    expect(getHostProjection(f.state).hostPrompt).toMatchObject({ kind: "round-divider", hostAction: "START_ROUND_3" });
    expect(hostControls(f.state)).toMatchObject({ legalActions: ["START_ROUND_3", "PAUSE_GAME"] });
    expect(() => f.command("DRAW_ROUND_3")).toThrowError(/Round 3 is not active/);
    expect(() => applyPoolCommand(f.state, {
      type: "SET_POOL_PICK",
      commandId: "too-early",
      expectedPoolRevision: f.state.pool.revision,
      playerId: f.playerIds[0]!,
      slotId: "not-created-yet",
      targetPlayerId: f.playerIds[1]!,
    }, f.context)).toThrowError(/closed/);

    f.command("PAUSE_GAME");
    expect(hostControls(f.state)).toMatchObject({ legalActions: ["RESUME_GAME"] });
    expect(() => f.command("START_ROUND_3")).toThrowError(/Resume the game/);
    f.clock.advance(30_000);
    f.command("RESUME_GAME");
    f.clock.advance(60_000);
    const startedAt = f.clock.now();
    const completedAt = f.state.round2!.completedAt;
    const eventCursor = f.events.length;
    f.command("START_ROUND_3");

    expect(f.state.phase).toBe("round3");
    expect(f.state.phaseStartedAt).toBe(startedAt);
    expect(f.state.round3?.startedAt).toBe(startedAt);
    expect(f.state.pool).toMatchObject({ status: "open", openedAt: startedAt });
    expect(f.state.round2?.completedAt).toBe(completedAt);
    expect(f.events.slice(eventCursor).some(event => event.type === "ROUND_2_COMPLETED")).toBe(false);
    expect(replayEvents(f.events)).toEqual(buildReplayProjection(f.state));

    // The new completion event is additive: historical exports without it
    // still reconstruct the same holdings, counters, pool, and settlement.
    expect(replayEvents(f.events.filter(event => event.type !== "ROUND_2_COMPLETED")))
      .toEqual(buildReplayProjection(f.state));
  });

  it("accepts persisted Round 3 state from before the divider timestamp existed", () => {
    const f = fixtureInRound3(3);
    delete f.state.round2!.completedAt;
    expect(getPublicProjection(f.state).roundDivider).toBeUndefined();
    f.context.random = new SequenceRandom([0], 0.5);
    expect(() => f.command("DRAW_ROUND_3")).not.toThrow();
    expect(f.state.round3?.turn).toBeDefined();
  });

  it("keeps scheduled turns separate from a Round 2 chain and counts opportunities once", () => {
    const f = fixtureInRound3(3);
    expect(f.state.phase).toBe("round3");
    for (const gift of Object.values(f.state.gifts)) {
      if (gift.kind !== "ordinary") continue;
      expect(gift.round2.opportunities).toBeGreaterThan(0);
      expect(gift.round2.taken).toBe(0);
      expect(gift.lock).toBeDefined();
    }
    for (const player of Object.values(f.state.players)) {
      expect(player.tokens).toBe(2); // initial one plus scheduled-turn credit, passes spend none
      expect(player.poolSlotCount).toBe(3);
    }
  });

  it("runs a Round 2 swap chain with token debit, shield movement, immediate-swap-back protection, and later scheduled credit", () => {
    const f = fixtureInRound2(3);
    const round2 = f.state.round2!;
    const scheduled = round2.turn!.scheduledPlayerId;
    const defenderGiftId = round2.turn!.decision.legalGiftIds[0]!;
    const defender = f.state.holderByGift[defenderGiftId];
    if (defender.kind !== "player") throw new Error("Expected player-held target");
    const defenderId = defender.playerId;
    const scheduledGiftId = giftOfPlayer(f.state, scheduled)!;
    const legalMenu = [...round2.turn!.decision.legalGiftIds];

    f.command("ROUND_2_SWAP", { targetGiftId: defenderGiftId });
    expect(f.state.round2!.turn!.scheduledPlayerId).toBe(scheduled);
    expect(f.state.round2!.turn!.actorId).toBe(defenderId);
    expect(f.state.players[scheduled]!.tokens).toBe(1);
    const takenGift = f.state.gifts[defenderGiftId];
    if (takenGift.kind !== "ordinary") throw new Error("Expected ordinary gift");
    expect(takenGift.round2.taken).toBe(1);
    for (const giftId of legalMenu) {
      const gift = f.state.gifts[giftId];
      if (gift.kind === "ordinary") expect(gift.round2.opportunities).toBe(1);
    }
    // The displaced player cannot immediately take back the gift now held by the prior actor.
    expect(f.state.round2!.turn!.decision.legalGiftIds).not.toContain(defenderGiftId);

    f.command("ROUND_2_PASS");
    expect(f.state.round2!.shieldGiftId).toBe(scheduledGiftId);
    // Responding in the first chain did not consume the defender's scheduled slot.
    while (f.state.phase === "round2" && f.state.round2?.turn && f.state.round2.turn.scheduledPlayerId !== defenderId) {
      f.command("ROUND_2_PASS");
    }
    if (f.state.round2?.turn) expect(f.state.players[defenderId]!.tokens).toBe(2);
  });

  it("resumes a defensive offer without rerolling, invalidates only picks on a defensive lock, and preserves initiative", () => {
    const f = fixtureInRound3(3);
    const scheduled = f.state.round3!.pending[0]!;
    const defender = f.state.round3!.pending[1]!;
    const bettor = scheduled;
    const slot = f.state.pool.slotsByPlayer[bettor]![0]!;
    let poolResult = applyPoolCommand(f.state, {
      type: "SET_POOL_PICK",
      commandId: "pick-defender",
      expectedPoolRevision: f.state.pool.revision,
      playerId: bettor,
      slotId: slot.id,
      targetPlayerId: defender,
    }, f.context);
    f.state = poolResult.state;
    f.events.push(...poolResult.events);
    f.context.random = new SequenceRandom([0, 0], 0);
    f.command("DRAW_ROUND_3");
    expect(f.state.round3!.scheduledPlayerId).toBe(scheduled);
    const beforePending = [...f.state.round3!.pending];
    f.command("ROUND_3_TAKE", { target: { kind: "player", playerId: defender } });
    const pendingDefense = f.state.round3!.turn!.pendingDefense!;
    expect(pendingDefense.defenderId).toBe(defender);
    expect(pendingDefense.roll).toBe(0);
    const publicSnapshot = getPublicProjection(f.state) as { round3: { decidingPlayerId: string } };
    expect(publicSnapshot.round3.decidingPlayerId).toBe(defender);

    // An independent bet save does not change the main game version or pending roll.
    const otherSlot = f.state.pool.slotsByPlayer[bettor]![1]!;
    const version = f.state.version;
    poolResult = applyPoolCommand(f.state, {
      type: "SET_POOL_PICK",
      commandId: "pick-other",
      expectedPoolRevision: f.state.pool.revision,
      playerId: bettor,
      slotId: otherSlot.id,
      targetPlayerId: f.playerIds.find(id => id !== bettor && id !== defender)!,
    }, f.context);
    f.state = poolResult.state;
    f.events.push(...poolResult.events);
    expect(f.state.version).toBe(version);
    expect(f.state.round3!.turn!.pendingDefense!.roll).toBe(0);

    f.command("RESOLVE_DEFENSE", { choice: "lock" });
    expect(f.state.players[defender]!.status).toBe("locked");
    expect(f.state.round3!.scheduledPlayerId).toBe(scheduled);
    expect(f.state.round3!.turn!.actorId).toBe(scheduled);
    expect(f.state.round3!.pending).toEqual(beforePending.filter(id => id !== defender));
    expect(f.state.pool.slotsByPlayer[bettor]![0]!.targetPlayerId).toBeUndefined();
    expect(f.state.pool.slotsByPlayer[bettor]![1]!.targetPlayerId).toBeDefined();
  });

  it("uses the stored defensive roll when the holder allows the swap", () => {
    const f = fixtureInRound3(3);
    f.context.random = new SequenceRandom([0, 0], 0);
    f.command("DRAW_ROUND_3");
    const attacker = f.state.round3!.scheduledPlayerId!;
    const defender = f.state.round3!.pending[0]!;
    const targetGiftId = giftOfPlayer(f.state, defender)!;
    const handedGiftId = giftOfPlayer(f.state, attacker)!;
    f.command("ROUND_3_TAKE", { target: { kind: "player", playerId: defender } });
    const storedRoll = f.state.round3!.turn!.pendingDefense!.roll;
    f.context.random = new SequenceRandom([0.99], 0.99);
    f.command("RESOLVE_DEFENSE", { choice: "allow" });
    expect(storedRoll).toBe(0);
    expect(giftOfPlayer(f.state, attacker)).toBe(targetGiftId);
    expect(giftOfPlayer(f.state, defender)).toBe(handedGiftId);
    expect(f.state.round3!.turn!.actorId).toBe(defender);
    expect(f.state.round3!.turn!.pendingDefense).toBeUndefined();
    expect(f.state.round3!.lastDecisionAt[attacker]).toBeDefined();
    expect(f.state.round3!.lastDecisionAt[defender]).toBeDefined();
  });

  it("applies a take lock to the new holder while the displaced player keeps deciding", () => {
    const f = fixtureInRound3(3);
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    const attacker = f.state.round3!.scheduledPlayerId!;
    const defender = f.state.round3!.pending[0]!;
    const targetGiftId = giftOfPlayer(f.state, defender)!;
    const gift = f.state.gifts[targetGiftId];
    if (gift.kind !== "ordinary" || !gift.lock) throw new Error("Expected ordinary gift");
    gift.lock.base = 99;
    gift.lock.factor = 10;
    f.state.round3!.turn!.currentOdds[targetGiftId] = 99;
    f.context.random = new SequenceRandom([0.999, 0.999], 0.999); // defense misses, increase crosses 100
    f.command("ROUND_3_TAKE", { target: { kind: "player", playerId: defender } });
    expect(f.state.players[attacker]!.status).toBe("locked");
    expect(f.state.players[attacker]!.lockedGiftId).toBe(targetGiftId);
    expect(f.state.round3!.turn!.actorId).toBe(defender);
    expect(f.state.round3!.scheduledPlayerId).toBe(attacker);
  });

  it("keeps a displaced responder's pending initiative slot and waits for the chain before cycle escalation", () => {
    const f = fixtureInRound3(3);
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    const scheduled = f.state.round3!.scheduledPlayerId!;
    const responder = f.state.round3!.pending[0]!;
    f.context.random = new SequenceRandom([0.999, 0.5], 0.5); // defense miss
    f.command("ROUND_3_TAKE", { target: { kind: "player", playerId: responder } });
    expect(f.state.round3!.turn!.actorId).toBe(responder);
    expect(f.state.round3!.scheduledPlayerId).toBe(scheduled);
    expect(f.state.round3!.pending).toContain(responder);
    expect(f.state.round3!.cycle).toBe(1);
    f.command("PASS_AND_PLAY");
    expect(f.state.round3!.pending).toContain(responder);
  });

  it("applies cycle locks simultaneously only after the final chain in the pass ends", () => {
    const f = fixtureInRound3(2);
    for (const gift of Object.values(f.state.gifts)) {
      if (gift.kind === "ordinary" && gift.lock) {
        gift.lock.base = 99;
        gift.lock.factor = 10;
      }
    }
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    f.command("PASS_AND_PLAY");
    expect(f.state.phase).toBe("round3");
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    f.context.random = new SequenceRandom([], 0.5);
    f.command("PASS_AND_PLAY");
    expect(f.state.phase).toBe("reveal");
    expect(Object.values(f.state.players).every(player => player.status === "locked")).toBe(true);
    expect(f.events.filter(event => event.type === "GIFT_LOCKED").every(event => event.data.cause === "cycle")).toBe(true);
  });

  it("ends a host trade immediately and gives a returning box holder no host target", () => {
    const f = fixtureInRound3(3);
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    const boxActor = f.state.round3!.scheduledPlayerId!;
    f.command("ROUND_3_TAKE", { target: { kind: "host", slotId: "host-a" } });
    expect(f.state.round3!.turn).toBeUndefined();
    expect(f.state.gifts[giftOfPlayer(f.state, boxActor)!]!.kind).toBe("box");
    const hostedOrdinaryId = Object.entries(f.state.holderByGift)
      .find(([, holder]) => holder.kind === "host" && holder.slotId === "host-a")![0];
    const hostedOrdinary = f.state.gifts[hostedOrdinaryId]!;
    if (hostedOrdinary.kind !== "ordinary" || !hostedOrdinary.lock) throw new Error("Expected a hosted ordinary gift");
    const hostedBase = hostedOrdinary.lock.base;
    const eventCursor = f.events.length;
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    f.command("ROUND_3_TAKE", { target: { kind: "host", slotId: "host-a" } });
    const returnedHostedGift = f.state.gifts[hostedOrdinaryId]!;
    if (returnedHostedGift.kind !== "ordinary" || !returnedHostedGift.lock) throw new Error("Expected the returned ordinary gift");
    expect(returnedHostedGift.lock.base).toBe(hostedBase);
    expect(f.events.slice(eventCursor).some(event =>
      event.type === "LOCK_ODDS_CHANGED" && event.data.giftId === hostedOrdinaryId,
    )).toBe(false);
    for (const gift of Object.values(f.state.gifts)) {
      if (gift.kind === "ordinary" && gift.lock && !gift.lock.locked) {
        gift.lock.base = 0;
        gift.lock.factor = 0;
      }
    }
    // Other players pass and play so the box holder remains active for the next cycle.
    const remainingThisCycle = f.state.round3!.pending.length;
    for (let index = 0; index < remainingThisCycle; index += 1) {
      f.context.random = new SequenceRandom([0], 0.5);
      f.command("DRAW_ROUND_3");
      f.command("PASS_AND_PLAY");
    }
    expect(f.state.phase).toBe("round3");
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    expect(f.state.round3!.scheduledPlayerId).toBe(boxActor);
    const legal = f.state.round3!.turn!.decision!.legalTargets;
    expect(legal.some(item => item.target.kind === "host")).toBe(false);
    expect(f.state.round3!.turn!.decision!.passOptions).toEqual(["pass-and-play"]);
  });

  it("marks tied pool favorites without exposing individual ballots in public or other-player projections", () => {
    const f = fixtureInRound3(4);
    const [a, b, c, d] = f.playerIds;
    for (const [bettor, target] of [[a, c], [b, d]] as Array<[string, string]>) {
      const slot = f.state.pool.slotsByPlayer[bettor]![0]!;
      const result = applyPoolCommand(f.state, {
        type: "SET_POOL_PICK",
        commandId: `pick-${bettor}`,
        expectedPoolRevision: f.state.pool.revision,
        playerId: bettor,
        slotId: slot.id,
        targetPlayerId: target,
      }, f.context);
      f.state = result.state;
      f.events.push(...result.events);
    }
    expect(poolFavoritePlayerIds(f.state)).toEqual([c, d].sort());
    const publicJson = JSON.stringify(getPublicProjection(f.state));
    expect(publicJson).not.toContain(f.state.pool.slotsByPlayer[a]![0]!.id);
    const playerJson = JSON.stringify(getPlayerProjection(f.state, b));
    expect(playerJson).not.toContain(f.state.pool.slotsByPlayer[a]![0]!.id);
    expect(playerJson).not.toContain('"zonk"');
    expect(JSON.stringify(getHostProjection(f.state))).not.toContain('"zonk"');
  });

  it("reveals a Mystery Box privately to its current holder before public reveal", () => {
    const f = fixtureInRound3(3);
    const [first, second, third] = f.playerIds as [string, string, string];
    const seatSnapshot = (id: string) => playerSnapshot(f.state, id, f.clock.now(), {
      photoRevisions: [], feedbackSubmitted: false, joinUrl: "https://example.test/?game=ELPHNT",
    });
    const redZonk = { color: "red", contents: "zonk" };

    expect(seatSnapshot(first)).not.toHaveProperty("player.currentMysteryBox");
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    f.command("ROUND_3_TAKE", { target: { kind: "host", slotId: "host-a" } });
    expect(seatSnapshot(first)).toMatchObject({ viewer: { currentMysteryBox: redZonk }, player: { currentMysteryBox: redZonk } });
    expect(seatSnapshot(first)).not.toHaveProperty("publicBoard.currentMysteryBox");
    expect(JSON.stringify(seatSnapshot(first).publicBoard)).not.toContain('"zonk"');
    expect(seatSnapshot(second)).not.toHaveProperty("player.currentMysteryBox");
    expect(JSON.stringify(getHostProjection(f.state))).not.toContain('"zonk"');
    expect(JSON.stringify(getPublicProjection(f.state))).not.toContain('"zonk"');

    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    f.command("ROUND_3_TAKE", { target: { kind: "player", playerId: first } });
    expect(seatSnapshot(second)).toMatchObject({ player: { currentMysteryBox: redZonk } });
    expect(seatSnapshot(first)).not.toHaveProperty("viewer.currentMysteryBox");
    expect(seatSnapshot(first)).not.toHaveProperty("player.currentMysteryBox");
    expect(seatSnapshot(first)).toHaveProperty("player.inspectedBoxColors", ["red"]);
    expect(seatSnapshot(third)).not.toHaveProperty("player.currentMysteryBox");
    expect(f.events.every(event => !Object.hasOwn(event.data, "currentMysteryBox"))).toBe(true);

    f.command("PASS_AND_LOCK");
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    f.command("ROUND_3_TAKE", { target: { kind: "host", slotId: "host-b" } });
    expect(f.state.phase).toBe("reveal");
    expect(seatSnapshot(third)).toHaveProperty("player.currentMysteryBox", { color: "blue", contents: "good" });
    f.command("REVEAL_BOXES");
    expect(seatSnapshot(third)).not.toHaveProperty("player.currentMysteryBox");
    expect(seatSnapshot(first)).toHaveProperty("player.revealedBoxContents", { red: "zonk", blue: "good" });
  });

  it("awards the earliest uninterrupted correct pick after a box enters play", () => {
    const f = fixtureInRound3(3);
    const zonkColor = f.state.boxContents!.red === "zonk" ? "red" : "blue";
    const zonkHostSlot = (Object.entries(f.state.holderByGift).find(([giftId, holder]) => {
      const gift = f.state.gifts[giftId];
      return gift.kind === "box" && gift.color === zonkColor && holder.kind === "host";
    })![1] as { kind: "host"; slotId: "host-a" | "host-b" }).slotId;
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    const zonkHolder = f.state.round3!.scheduledPlayerId!;
    const [earlyBettor, laterBettor] = f.playerIds.filter(id => id !== zonkHolder);
    const setPick = (bettor: string, target: string, label: string): void => {
      const slot = f.state.pool.slotsByPlayer[bettor]![0]!;
      const result = applyPoolCommand(f.state, {
        type: "SET_POOL_PICK",
        commandId: label,
        expectedPoolRevision: f.state.pool.revision,
        playerId: bettor,
        slotId: slot.id,
        targetPlayerId: target,
      }, f.context);
      f.state = result.state;
      f.events.push(...result.events);
    };
    setPick(earlyBettor!, zonkHolder, "early");
    setPick(laterBettor!, zonkHolder, "later");
    // The early bettor changes away and back, losing only this slot's priority.
    setPick(earlyBettor!, laterBettor!, "change-away");
    setPick(earlyBettor!, zonkHolder, "change-back");
    f.command("ROUND_3_TAKE", { target: { kind: "host", slotId: zonkHostSlot } });
    while (f.state.phase === "round3") {
      f.context.random = new SequenceRandom([0], 0.5);
      f.command("DRAW_ROUND_3");
      f.command("PASS_AND_LOCK");
    }
    f.command("REVEAL_BOXES");
    expect(f.state.settlement!.zonkHolder).toEqual({ kind: "player", playerId: zonkHolder });
    expect(f.state.settlement!.poolWinnerId).toBe(laterBettor);
    expect((getPublicProjection(f.state).settlement as Record<string, unknown>)).not.toHaveProperty("winningSlotId");
    expect([...f.events].reverse().find(event => event.type === "POOL_SETTLED")!.data).not.toHaveProperty("winningSlotId");
    f.command("CHOOSE_HOST_PRIZE", { slotId: zonkHostSlot });
    expect(f.state.phase).toBe("finished");
  });

  it("closes on the last ordinary lock, rejects late bets, reveals a host-held zonk, and replays the final result", () => {
    const f = fixtureInRound3(2);
    while (f.state.phase === "round3") {
      if (!f.state.round3!.turn) {
        f.context.random = new SequenceRandom([0], 0.5);
        f.command("DRAW_ROUND_3");
      }
      f.command("PASS_AND_LOCK");
    }
    expect(f.state.phase).toBe("reveal");
    const player = f.playerIds[0]!;
    const slot = f.state.pool.slotsByPlayer[player]![0]!;
    expect(() => applyPoolCommand(f.state, {
      type: "SET_POOL_PICK",
      commandId: "late",
      expectedPoolRevision: f.state.pool.revision,
      playerId: player,
      slotId: slot.id,
      targetPlayerId: f.playerIds[1]!,
    }, f.context)).toThrowError(/closed/);
    f.command("REVEAL_BOXES");
    expect(f.state.settlement!.noWinnerReason).toBe("host-held-zonk");
    f.command("RECORD_FALLBACK", { disposition: "Use a raffle for both host gifts" });
    expect(f.state.phase).toBe("finished");
    expect(replayEvents(f.events)).toEqual(buildReplayProjection(f.state));

    const missingSetup = f.events.filter(event => event.type !== "BOX_ASSIGNMENT_SET");
    expect(() => replayEvents(missingSetup)).toThrowError(/without a recorded Mystery Box setup/);
    const changedSetup = structuredClone(f.events);
    const setup = changedSetup.find(event => event.type === "BOX_ASSIGNMENT_SET")!;
    setup.data.zonkColor = setup.data.zonkColor === "red" ? "blue" : "red";
    expect(() => replayEvents(changedSetup)).toThrowError(/did not match the recorded setup/);
  });

  it("opens player feedback only after the public reveal and keeps it open after finish", () => {
    const f = fixtureInRound3(2);
    while (f.state.phase === "round3") {
      if (!f.state.round3!.turn) {
        f.context.random = new SequenceRandom([0], 0.5);
        f.command("DRAW_ROUND_3");
      }
      f.command("PASS_AND_LOCK");
    }
    const playerId = f.playerIds[0]!;
    const project = (submitted = false) => playerSnapshot(f.state, playerId, f.clock.now(), {
      photoRevisions: [],
      feedbackSubmitted: submitted,
      joinUrl: "https://play.example.test/?view=player&game=ELPHNT",
    });

    expect(f.state.phase).toBe("reveal");
    expect(project()).toMatchObject({ feedbackOpen: false, player: { feedbackOpen: false, feedbackSubmitted: false } });

    f.command("REVEAL_BOXES");
    expect(project()).toMatchObject({ feedbackOpen: true, player: { feedbackOpen: true, feedbackSubmitted: false } });
    expect(project(true)).toMatchObject({ feedbackOpen: true, player: { feedbackOpen: true, feedbackSubmitted: true } });

    f.command("RECORD_FALLBACK", { disposition: "Use a raffle for both host gifts" });
    expect(f.state.phase).toBe("finished");
    expect(project()).toMatchObject({ feedbackOpen: true, player: { feedbackOpen: true } });
  });

  it("reconstructs history from domain events and rejects tampered weights or missing swaps", () => {
    const f = fixtureInRound3(3);
    f.context.random = new SequenceRandom([0], 0.5);
    f.command("DRAW_ROUND_3");
    expect(replayEvents(f.events)).toEqual(buildReplayProjection(f.state));

    const changedWeight = structuredClone(f.events);
    const draw = changedWeight.find(event => event.type === "INITIATIVE_DRAWN")!;
    const eligible = draw.data.eligible as Array<{ weight: number }>;
    eligible[0]!.weight += 0.25;
    expect(() => replayEvents(changedWeight)).toThrowError(/initiative wait or weight/iu);

    const missingReveal = structuredClone(f.events).filter(event => event.type !== "GIFT_REVEALED");
    expect(() => replayEvents(missingReveal)).toThrowError(/checkpoint|reveal/iu);
  });
});

