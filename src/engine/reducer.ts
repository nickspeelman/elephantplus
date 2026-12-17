import type {
  BoxColor,
  CreateGameInput,
  EngineContext,
  EngineResult,
  EventDraft,
  GameCommand,
  GameState,
  GiftId,
  Holder,
  HostUndoFrame,
  HostSlotId,
  JoinPlayerInput,
  LockCause,
  OpeningState,
  OrdinaryGiftState,
  PlayerId,
  PoolCommand,
  PoolSlot,
  PrizeHostSlotId,
  Principal,
  Round3Turn,
  TargetPreview,
  TargetRef,
} from "../shared/domain";
import { RULES_VERSION } from "../shared/domain";
import { RuleError, invariant } from "./errors";
import {
  calculateLockParameters,
  chooseWeighted,
  cycleIncrease,
  initiativeWeight,
  LOWEST_UNTAKEN_BONUS_LOCK_INITIALIZATION,
  pauseAdjustedMilliseconds,
  takeIncrease,
  turnCarryover,
} from "./math";
import {
  activePlayerIds,
  assertGameInvariants,
  boxGiftId,
  buildReplayProjection,
  cloneState,
  exchangeGiftHolders,
  exchangeShouldClose,
  giftInHostSlot,
  giftOfPlayer,
  normalizePlayerName,
  playerHoldingGift,
  takeLockOddsForGift,
} from "./state";

interface Work {
  state: GameState;
  events: EventDraft[];
  commandId: string;
  principal: Principal;
  now: string;
  context: EngineContext;
}

interface EmitOptions {
  visibility?: EventDraft["visibility"];
  decidingPlayerId?: PlayerId;
  affectedPlayerIds?: PlayerId[];
  affectedGiftIds?: GiftId[];
  privatePlayerId?: PlayerId;
  decisionId?: string;
  chainId?: string;
  causationId?: string;
}

function emit(work: Work, type: string, data: Record<string, unknown>, options: EmitOptions = {}): void {
  const round3 = work.state.round3;
  const round2 = work.state.round2;
  work.events.push({
    type,
    at: work.now,
    visibility: options.visibility ?? "public",
    commandId: work.commandId,
    phase: work.state.phase,
    cycle: round3?.cycle,
    scheduledPlayerId: round3?.scheduledPlayerId ?? round2?.turn?.scheduledPlayerId,
    chainId: options.chainId ?? round3?.turn?.chainId ?? round2?.turn?.chainId,
    decisionId: options.decisionId ?? round3?.turn?.decision?.id ?? round3?.turn?.pendingDefense?.id ?? round2?.turn?.decision?.id,
    principal: work.principal,
    decidingPlayerId: options.decidingPlayerId,
    affectedPlayerIds: options.affectedPlayerIds,
    affectedGiftIds: options.affectedGiftIds,
    privatePlayerId: options.privatePlayerId,
    causationId: options.causationId,
    data,
  });
}

function checkpoint(work: Work): void {
  // Checkpoints are export/replay integrity witnesses. They can contain private
  // pool slots, so they must never be treated as a live host projection.
  emit(work, "STATE_COMMITTED", { replay: buildReplayProjection(work.state) }, { visibility: "secret" });
}

function sample(context: EngineContext, label: string): number {
  const result = context.random.next(label);
  invariant(result >= 0 && result < 1, "RANDOM_OUT_OF_RANGE", `Random sample for ${label} must be in [0, 1).`);
  return result;
}

function shuffled<T>(values: T[], context: EngineContext, label: string): { values: T[]; samples: number[] } {
  const result = [...values];
  const samples: number[] = [];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const draw = sample(context, `${label}:${index}`);
    samples.push(draw);
    const swapWith = Math.floor(draw * (index + 1));
    [result[index], result[swapWith]] = [result[swapWith]!, result[index]!];
  }
  return { values: result, samples };
}

function requireVersion(state: GameState, expected: number): void {
  if (state.version !== expected) {
    throw new RuleError("VERSION_CONFLICT", "The game changed. Refresh before recording this answer.", {
      expected,
      actual: state.version,
    });
  }
}

function requireHostPlayable(work: Work): void {
  invariant(!work.state.pausedAt, "GAME_PAUSED", "Resume the game before recording a game action.");
}

export function createGame(input: CreateGameInput, context: EngineContext): EngineResult {
  const now = context.clock.now();
  const redId = context.ids.next("gift-red");
  const blueId = context.ids.next("gift-blue");
  const state: GameState = {
    gameId: input.gameId,
    code: input.code.trim().toUpperCase(),
    rulesVersion: RULES_VERSION,
    schemaVersion: 1,
    version: 1,
    phase: "lobby",
    createdAt: now,
    phaseStartedAt: now,
    rosterFrozen: false,
    pauses: [],
    players: {},
    playerOrder: [],
    gifts: {
      [redId]: { id: redId, kind: "box", color: "red", photoRevision: 0 },
      [blueId]: { id: blueId, kind: "box", color: "blue", photoRevision: 0 },
    },
    holderByGift: {
      [redId]: { kind: "host", slotId: "host-a" },
      [blueId]: { kind: "host", slotId: "host-b" },
    },
    pool: { revision: 0, status: "closed", slotsByPlayer: {}, nextSequence: 1 },
  };
  const work: Work = { state, events: [], commandId: input.commandId, principal: { role: "host" }, now, context };
  emit(work, "GAME_CREATED", { gameId: state.gameId, code: state.code, rulesVersion: state.rulesVersion });
  emit(work, "MYSTERY_BOXES_CREATED", {
    giftIds: { red: redId, blue: blueId },
    initialHostSlots: { "host-a": redId, "host-b": blueId },
  }, { visibility: "secret", affectedGiftIds: [redId, blueId] });
  checkpoint(work);
  assertGameInvariants(state);
  return { state, events: work.events };
}

function setBoxAssignment(work: Work, zonkColor: BoxColor): void {
  invariant(work.state.phase === "lobby" && !work.state.rosterFrozen, "BOX_ASSIGNMENT_CLOSED", "Mystery Box setup closes when the roster freezes.");
  invariant(zonkColor === "red" || zonkColor === "blue", "INVALID_BOX_COLOR", "Choose the red or blue Mystery Box as the zonk.");
  const previousZonkColor = work.state.boxContents
    ? work.state.boxContents.red === "zonk" ? "red" : "blue"
    : undefined;
  work.state.boxContents = zonkColor === "red"
    ? { red: "zonk", blue: "good" }
    : { red: "good", blue: "zonk" };
  emit(work, "BOX_ASSIGNMENT_SET", { zonkColor, previousZonkColor }, {
    visibility: "secret",
    affectedGiftIds: [boxGiftId(work.state, "red"), boxGiftId(work.state, "blue")],
  });
}

function renamePlayer(work: Work, playerId: PlayerId, name: string): void {
  const player = work.state.players[playerId];
  invariant(player && !player.removedAt, "PLAYER_NOT_FOUND", "Choose a player in this game.");
  const displayName = name.trim();
  invariant(displayName.length > 0 && displayName.length <= 100 && !displayName.includes("\u0000"), "INVALID_PLAYER_NAME", "Enter a player name between 1 and 100 characters.");
  const normalizedName = normalizePlayerName(displayName);
  invariant(
    !Object.values(work.state.players).some(candidate => !candidate.removedAt && candidate.id !== playerId && candidate.normalizedName === normalizedName),
    "DUPLICATE_NAME",
    "That display name is already in this game.",
  );
  player.displayName = displayName;
  player.normalizedName = normalizedName;
  emit(work, "PLAYER_RENAMED", { playerId }, { visibility: "host", affectedPlayerIds: [playerId] });
}

function renameGift(work: Work, giftId: GiftId, name: string): void {
  const gift = work.state.gifts[giftId];
  invariant(gift?.kind === "ordinary" && gift.revealedAt, "GIFT_NOT_OPENED", "Choose an opened gift to rename.");
  const giftName = name.trim();
  invariant(giftName.length > 0 && giftName.length <= 100, "INVALID_GIFT_NAME", "Enter a gift name between 1 and 100 characters.");
  gift.name = giftName;
  emit(work, "GIFT_RENAMED", { giftId }, { visibility: "host", affectedGiftIds: [giftId] });
}

export function joinPlayer(state: GameState, input: JoinPlayerInput, context: EngineContext): EngineResult {
  invariant(state.phase === "lobby" && !state.rosterFrozen, "ROSTER_FROZEN", "This game's roster is frozen.");
  const displayName = input.displayName.trim();
  const pronouns = input.pronouns.trim();
  invariant(displayName.length > 0 && !displayName.includes("\0"), "NAME_REQUIRED", "A valid display name is required.");
  invariant(pronouns.length > 0, "PRONOUNS_REQUIRED", "Pronouns are required.");
  const normalizedName = normalizePlayerName(displayName);
  invariant(
    !Object.values(state.players).some(player => !player.removedAt && player.normalizedName === normalizedName),
    "DUPLICATE_NAME",
    "That display name is already in this game.",
  );
  const next = cloneState(state);
  const now = context.clock.now();
  const id = context.ids.next("player");
  next.players[id] = {
    id,
    pseudonym: `seat-${Object.keys(next.players).length + 1}`,
    displayName,
    normalizedName,
    pronouns,
    joinedAt: now,
    tokens: 0,
    poolSlotCount: 0,
    status: "waiting",
    knownBoxes: [],
    photoRevision: 0,
  };
  next.playerOrder.push(id);
  next.version += 1;
  const work: Work = { state: next, events: [], commandId: input.commandId, principal: { role: "player", playerId: id }, now, context };
  emit(work, "PLAYER_JOINED", {
    playerId: id,
    pseudonym: next.players[id]!.pseudonym,
    displayName,
    pronouns,
  }, { affectedPlayerIds: [id] });
  checkpoint(work);
  assertGameInvariants(next);
  return { state: next, events: work.events };
}

function startOpening(work: Work): void {
  invariant(work.state.phase === "lobby", "WRONG_PHASE", "Opening can start only from the lobby.");
  invariant(work.state.boxContents, "BOX_ASSIGNMENT_REQUIRED", "Record which Mystery Box contains the zonk before freezing the roster.");
  invariant(work.state.playerOrder.length > 0, "EMPTY_ROSTER", "At least one player must join first.");
  work.state.rosterFrozen = true;
  const wrappedGifts: Array<{ giftId: GiftId; wrappedNumber: number }> = [];
  for (let index = 0; index < work.state.playerOrder.length; index += 1) {
    const giftId = work.context.ids.next("gift");
    work.state.gifts[giftId] = {
      id: giftId,
      kind: "ordinary",
      wrappedNumber: index + 1,
      photoRevision: 0,
      round2: { taken: 0, opportunities: 0 },
    };
    work.state.holderByGift[giftId] = { kind: "wrapped" };
    wrappedGifts.push({ giftId, wrappedNumber: index + 1 });
  }
  const order = shuffled(work.state.playerOrder, work.context, "opening-order");
  work.state.phase = "opening";
  work.state.phaseStartedAt = work.now;
  work.state.opening = { order: order.values, cursor: 0 };
  emit(work, "ROSTER_FROZEN", { playerIds: [...work.state.playerOrder] });
  emit(work, "WRAPPED_GIFTS_CREATED", { gifts: wrappedGifts }, { visibility: "secret", affectedGiftIds: wrappedGifts.map(gift => gift.giftId) });
  emit(work, "OPENING_ORDER_DRAWN", { order: order.values, samples: order.samples });
  emit(work, "PHASE_CHANGED", { from: "lobby", to: "opening" });
  callOpening(work);
}

function callOpening(work: Work): NonNullable<OpeningState["called"]> {
  invariant(work.state.phase === "opening" && work.state.opening, "WRONG_PHASE", "Opening is not active.");
  const opening = work.state.opening;
  invariant(!opening.called, "OPENING_ALREADY_CALLED", "The current opener has already been called.");
  const playerId = opening.order[opening.cursor];
  invariant(playerId, "OPENING_COMPLETE", "Every player has already opened a gift.");
  const decisionId = work.context.ids.next("opening-decision");
  const called = { playerId, decisionId, calledAt: work.now };
  opening.called = called;
  emit(work, "OPENING_CALLED", { playerId, orderIndex: opening.cursor }, {
    decidingPlayerId: playerId,
    affectedPlayerIds: [playerId],
    decisionId,
  });
  return called;
}

function confirmOpening(work: Work, giftId: GiftId, revealedNameValue: string): void {
  invariant(work.state.phase === "opening" && work.state.opening, "WRONG_PHASE", "Opening is not active.");
  const opening = work.state.opening;
  const gift = work.state.gifts[giftId];
  invariant(gift?.kind === "ordinary", "INVALID_GIFT", "Choose an ordinary wrapped gift.");
  invariant(work.state.holderByGift[giftId]?.kind === "wrapped", "GIFT_NOT_WRAPPED", "That gift has already been opened.");
  const revealedName = revealedNameValue.trim();
  invariant(revealedName.length > 0, "GIFT_NAME_REQUIRED", "Record the revealed gift name.");
  const called = opening.called ?? callOpening(work);
  const playerId = called.playerId;
  gift.name = revealedName;
  gift.revealedAt = work.now;
  gift.openedBy = playerId;
  work.state.holderByGift[giftId] = { kind: "player", playerId };
  emit(work, "GIFT_REVEALED", { giftId, revealedName, openerId: playerId }, {
    affectedPlayerIds: [playerId],
    affectedGiftIds: [giftId],
    decisionId: called.decisionId,
  });
  emit(work, "OPENING_CONFIRMED", {
    playerId,
    giftId,
    calledAt: called.calledAt,
    confirmedAt: work.now,
  }, {
    affectedPlayerIds: [playerId],
    affectedGiftIds: [giftId],
    decisionId: called.decisionId,
  });
  opening.cursor += 1;
  delete opening.called;
  if (opening.cursor < opening.order.length) callOpening(work);
}

function round2LegalGifts(state: GameState, actorId: PlayerId): GiftId[] {
  const round2 = state.round2!;
  const turn = round2.turn!;
  const excludedPlayer = turn.lastSuccessfulSwap?.displacedId === actorId
    ? turn.lastSuccessfulSwap.attackerId
    : undefined;
  const legal: GiftId[] = [];
  for (const playerId of state.playerOrder) {
    if (playerId === actorId || playerId === excludedPlayer) continue;
    const giftId = giftOfPlayer(state, playerId);
    if (!giftId || giftId === round2.shieldGiftId) continue;
    if (state.gifts[giftId]?.kind === "ordinary") legal.push(giftId);
  }
  return legal.sort();
}

function offerRound2Decision(work: Work): void {
  const round2 = work.state.round2!;
  const turn = round2.turn!;
  const actor = work.state.players[turn.actorId]!;
  const legalGiftIds = round2LegalGifts(work.state, turn.actorId);
  const opportunityEligible = actor.tokens > 0 && legalGiftIds.length > 0;
  const id = work.context.ids.next("round2-decision");
  turn.decision = { id, actorId: turn.actorId, offeredAt: work.now, legalGiftIds, opportunityEligible };
  emit(work, "DECISION_OFFERED", {
    round: 2,
    actorId: turn.actorId,
    scheduledPlayerId: turn.scheduledPlayerId,
    legalGiftIds,
    tokens: actor.tokens,
    forcedEnd: !opportunityEligible,
  }, { decidingPlayerId: turn.actorId, affectedPlayerIds: [turn.actorId], decisionId: id });
  if (!opportunityEligible) {
    emit(work, "DECISION_RESOLVED", {
      round: 2,
      actorId: turn.actorId,
      action: actor.tokens === 0 ? "forced-zero-tokens" : "forced-no-targets",
      forced: true,
      shieldMoved: false,
      shieldGiftId: round2.shieldGiftId,
    }, { decidingPlayerId: turn.actorId, affectedPlayerIds: [turn.actorId], decisionId: id });
    endRound2Turn(work);
  }
}

function beginRound2ScheduledTurn(work: Work): void {
  const round2 = work.state.round2!;
  if (round2.cursor >= round2.order.length) {
    completeRound2(work);
    return;
  }
  const scheduledPlayerId = round2.order[round2.cursor]!;
  const player = work.state.players[scheduledPlayerId]!;
  const before = player.tokens;
  player.tokens += 1;
  round2.turn = {
    chainId: work.context.ids.next("round2-chain"),
    scheduledPlayerId,
    actorId: scheduledPlayerId,
    decision: undefined as never,
  };
  emit(work, "TOKEN_CREDITED", {
    playerId: scheduledPlayerId,
    before,
    after: player.tokens,
    reason: "scheduled-turn",
  }, { affectedPlayerIds: [scheduledPlayerId] });
  emit(work, "ROUND_2_TURN_STARTED", { scheduledPlayerId, orderIndex: round2.cursor }, {
    affectedPlayerIds: [scheduledPlayerId],
    chainId: round2.turn.chainId,
  });
  offerRound2Decision(work);
}

function endRound2Turn(work: Work, advanceCursor = true): void {
  const round2 = work.state.round2!;
  const completed = round2.turn?.scheduledPlayerId;
  const chainId = round2.turn?.chainId;
  emit(work, "ROUND_2_TURN_ENDED", { scheduledPlayerId: completed, orderIndex: round2.cursor }, {
    affectedPlayerIds: completed ? [completed] : undefined,
    chainId,
  });
  delete round2.turn;
  if (advanceCursor) round2.cursor += 1;
  beginRound2ScheduledTurn(work);
}

function startRound2(work: Work): void {
  invariant(work.state.phase === "opening" && work.state.opening, "WRONG_PHASE", "Round 2 can start only after opening.");
  invariant(
    work.state.opening.cursor === work.state.opening.order.length && !work.state.opening.called,
    "OPENING_INCOMPLETE",
    "Every player must open exactly one gift first.",
  );
  const order = shuffled(work.state.playerOrder, work.context, "round2-order");
  for (const playerId of work.state.playerOrder) {
    const player = work.state.players[playerId]!;
    player.tokens = 1;
    player.status = "trading";
  }
  work.state.phase = "round2";
  work.state.phaseStartedAt = work.now;
  work.state.round2 = { order: order.values, cursor: 0 };
  emit(work, "ROUND_2_ORDER_DRAWN", { order: order.values, samples: order.samples });
  emit(work, "ROUND_2_TOKENS_INITIALIZED", {
    balances: Object.fromEntries(work.state.playerOrder.map(id => [id, 1])),
  });
  emit(work, "PHASE_CHANGED", { from: "opening", to: "round2" });
  beginRound2ScheduledTurn(work);
}

function commitRound2Opportunities(work: Work): void {
  const decision = work.state.round2!.turn!.decision;
  if (!decision.opportunityEligible) return;
  const deltas: Record<GiftId, { before: number; after: number }> = {};
  for (const giftId of decision.legalGiftIds) {
    const gift = work.state.gifts[giftId] as OrdinaryGiftState;
    const before = gift.round2.opportunities;
    gift.round2.opportunities += 1;
    deltas[giftId] = { before, after: gift.round2.opportunities };
  }
  emit(work, "ROUND_2_OPPORTUNITIES_CREDITED", { legalGiftIds: decision.legalGiftIds, deltas }, {
    decidingPlayerId: decision.actorId,
    affectedGiftIds: decision.legalGiftIds,
    decisionId: decision.id,
  });
}

function round2Swap(work: Work, targetGiftId: GiftId): void {
  invariant(work.state.phase === "round2" && work.state.round2?.turn, "WRONG_PHASE", "Round 2 is not awaiting a decision.");
  const turn = work.state.round2.turn;
  const decision = turn.decision;
  invariant(decision.legalGiftIds.includes(targetGiftId), "ILLEGAL_TARGET", "That gift is not available for this swap.");
  const actorId = turn.actorId;
  const defenderId = playerHoldingGift(work.state, targetGiftId);
  invariant(defenderId, "TARGET_NOT_PLAYER_HELD", "Round 2 targets must be held by another player.");
  const actorGiftId = giftOfPlayer(work.state, actorId);
  invariant(actorGiftId, "ACTOR_GIFT_MISSING", "The decision-maker must hold a gift.");
  const actor = work.state.players[actorId]!;
  invariant(actor.tokens > 0, "NO_TOKEN", "The decision-maker has no swap token.");
  commitRound2Opportunities(work);
  const tokenBefore = actor.tokens;
  actor.tokens -= 1;
  const targetGift = work.state.gifts[targetGiftId] as OrdinaryGiftState;
  const takeBefore = targetGift.round2.taken;
  targetGift.round2.taken += 1;
  exchangeGiftHolders(work.state, actorGiftId, targetGiftId);
  emit(work, "DECISION_RESOLVED", { round: 2, actorId, action: "swap", targetGiftId }, {
    decidingPlayerId: actorId,
    affectedPlayerIds: [actorId, defenderId],
    affectedGiftIds: [actorGiftId, targetGiftId],
    decisionId: decision.id,
  });
  emit(work, "ROUND_2_SWAP_COMPLETED", {
    actorId,
    displacedPlayerId: defenderId,
    targetGiftId,
    handedGiftId: actorGiftId,
    tokenBefore,
    tokenAfter: actor.tokens,
    takenBefore: takeBefore,
    takenAfter: targetGift.round2.taken,
    holdersAfter: structuredClone(work.state.holderByGift),
  }, {
    affectedPlayerIds: [actorId, defenderId],
    affectedGiftIds: [actorGiftId, targetGiftId],
    decisionId: decision.id,
  });
  turn.lastSuccessfulSwap = { attackerId: actorId, displacedId: defenderId, takenGiftId: targetGiftId, handedGiftId: actorGiftId };
  turn.actorId = defenderId;
  offerRound2Decision(work);
}

function round2Pass(work: Work): void {
  invariant(work.state.phase === "round2" && work.state.round2?.turn, "WRONG_PHASE", "Round 2 is not awaiting a decision.");
  const round2 = work.state.round2;
  const turn = round2.turn!;
  const decision = turn.decision;
  invariant(decision.opportunityEligible, "FORCED_DECISION", "This decision should already have ended automatically.");
  commitRound2Opportunities(work);
  const giftId = giftOfPlayer(work.state, turn.actorId);
  invariant(giftId, "ACTOR_GIFT_MISSING", "The decision-maker must hold a gift.");
  const priorShield = round2.shieldGiftId;
  round2.shieldGiftId = giftId;
  emit(work, "DECISION_RESOLVED", { round: 2, actorId: turn.actorId, action: "pass", forced: false, shieldMoved: true }, {
    decidingPlayerId: turn.actorId,
    affectedPlayerIds: [turn.actorId],
    affectedGiftIds: [giftId],
    decisionId: decision.id,
  });
  emit(work, "SHIELD_MOVED", { fromGiftId: priorShield, toGiftId: giftId }, {
    affectedPlayerIds: [turn.actorId],
    affectedGiftIds: priorShield ? [priorShield, giftId] : [giftId],
  });
  endRound2Turn(work);
}

function completeRound2(work: Work): void {
  const round2 = work.state.round2!;
  invariant(work.state.phase === "round2", "WRONG_PHASE", "Round 2 is not active.");
  invariant(round2.cursor >= round2.order.length && !round2.turn, "ROUND_2_INCOMPLETE", "Finish every Round 2 turn before continuing.");
  if (round2.completedAt) return;
  if (round2.shieldGiftId) {
    emit(work, "SHIELD_CLEARED", { giftId: round2.shieldGiftId }, { affectedGiftIds: [round2.shieldGiftId] });
    delete round2.shieldGiftId;
  }
  round2.completedAt = work.now;
  emit(work, "ROUND_2_COMPLETED", {
    completedAt: work.now,
    tokenBalances: Object.fromEntries(work.state.playerOrder.map(id => [id, work.state.players[id]!.tokens])),
  });
}

function startRound3(work: Work): void {
  invariant(work.state.phase === "round2" && work.state.round2, "WRONG_PHASE", "Round 3 can start only after Round 2.");
  invariant(
    work.state.round2.cursor >= work.state.round2.order.length && !work.state.round2.turn,
    "ROUND_2_INCOMPLETE",
    "Finish every Round 2 turn before starting Round 3.",
  );
  // A persisted state created during rollout may be at the completed cursor
  // without the new timestamp. Normalize it through the same public event.
  completeRound2(work);
  enterRound3(work);
}

function enterRound3(work: Work): void {
  const ordinary = Object.values(work.state.gifts).filter((gift): gift is OrdinaryGiftState => gift.kind === "ordinary");
  const counts = Object.fromEntries(ordinary.map(gift => [gift.id, gift.round2]));
  const parameters = calculateLockParameters(work.state.playerOrder.length, counts, LOWEST_UNTAKEN_BONUS_LOCK_INITIALIZATION);
  for (const gift of ordinary) gift.lock = { ...parameters[gift.id]!, locked: false };
  const slotsByPlayer: GameState["pool"]["slotsByPlayer"] = {};
  for (const playerId of work.state.playerOrder) {
    const player = work.state.players[playerId]!;
    player.poolSlotCount = 1 + player.tokens;
    player.status = "trading";
    slotsByPlayer[playerId] = Array.from({ length: player.poolSlotCount }, (_, index) => ({
      id: work.context.ids.next("pool-slot"),
      index,
      bettorId: playerId,
    }));
  }
  work.state.pool = {
    revision: work.state.pool.revision + 1,
    status: "open",
    slotsByPlayer,
    nextSequence: 1,
    openedAt: work.now,
  };
  work.state.phase = "round3";
  work.state.phaseStartedAt = work.now;
  work.state.round3 = {
    startedAt: work.now,
    cycle: 1,
    pending: [...work.state.playerOrder],
    drawnThisCycle: [],
    lastDecisionAt: {},
  };
  emit(work, "ROUND_2_RECONCILED", {
    lockInitialization: LOWEST_UNTAKEN_BONUS_LOCK_INITIALIZATION,
    counts: structuredClone(counts),
    parameters: structuredClone(parameters),
    tokenBalances: Object.fromEntries(work.state.playerOrder.map(id => [id, work.state.players[id]!.tokens])),
  }, { visibility: "host", affectedGiftIds: ordinary.map(gift => gift.id) });
  emit(work, "POOL_OPENED", {
    slots: Object.fromEntries(Object.entries(slotsByPlayer).map(([id, slots]) => [id, slots.length])),
    poolRevision: work.state.pool.revision,
  });
  emit(work, "POOL_SLOTS_CREATED", { slotsByPlayer: structuredClone(slotsByPlayer) }, { visibility: "secret" });
  emit(work, "ROUND_3_STARTED", { cycle: 1, activePlayerIds: [...work.state.playerOrder] });
  emit(work, "PHASE_CHANGED", { from: "round2", to: "round3" });
}

function currentOddsForGift(state: GameState, turn: Round3Turn, giftId: GiftId): number {
  const gift = state.gifts[giftId];
  invariant(gift?.kind === "ordinary" && gift.lock, "LOCK_ODDS_UNAVAILABLE", "Ordinary gift lock odds are unavailable.");
  return turn.currentOdds[giftId] ?? gift.lock.base;
}

function boxAlreadyTaken(turn: Round3Turn, actorId: PlayerId, color: BoxColor): boolean {
  return (turn.colorsTakenByActor[actorId] ?? []).includes(color);
}

function round3LegalTargets(state: GameState, turn: Round3Turn): TargetPreview[] {
  const actorId = turn.actorId;
  const actorGiftId = giftOfPlayer(state, actorId);
  invariant(actorGiftId, "ACTOR_GIFT_MISSING", "The decision-maker must hold a gift.");
  const actorGift = state.gifts[actorGiftId]!;
  const excludedPlayer = turn.lastSuccessfulSwap?.displacedId === actorId
    ? turn.lastSuccessfulSwap.attackerId
    : undefined;
  const targets: TargetPreview[] = [];
  for (const playerId of state.playerOrder) {
    if (playerId === actorId || playerId === excludedPlayer || state.players[playerId]?.status !== "trading") continue;
    const giftId = giftOfPlayer(state, playerId);
    if (!giftId) continue;
    const gift = state.gifts[giftId]!;
    if (gift.kind === "box" && boxAlreadyTaken(turn, actorId, gift.color)) continue;
    const current = gift.kind === "ordinary" ? currentOddsForGift(state, turn, giftId) : 0;
    targets.push({
      target: { kind: "player", playerId, giftId },
      defensiveOfferProbability: gift.kind === "ordinary" ? current / 100 : 0,
      takeLockProbabilityIfSwapGoesThrough: takeLockOddsForGift(state, giftId),
    });
  }
  if (actorGift.kind !== "box") {
    const hostGifts = Object.entries(state.holderByGift)
      .filter((entry): entry is [GiftId, Extract<Holder, { kind: "host" }>] => entry[1].kind === "host")
      .sort(([, left], [, right]) => left.slotId.localeCompare(right.slotId));
    for (const [giftId, { slotId }] of hostGifts) {
      const gift = state.gifts[giftId]!;
      if (gift.kind === "box" && boxAlreadyTaken(turn, actorId, gift.color)) continue;
      targets.push({
        target: { kind: "host", slotId, giftId },
        defensiveOfferProbability: 0,
        takeLockProbabilityIfSwapGoesThrough: takeLockOddsForGift(state, giftId),
      });
    }
  }
  return targets;
}

function offerRound3Decision(work: Work): void {
  const turn = work.state.round3!.turn!;
  const actorGiftId = giftOfPlayer(work.state, turn.actorId);
  invariant(actorGiftId, "ACTOR_GIFT_MISSING", "The decision-maker must hold a gift.");
  const gift = work.state.gifts[actorGiftId]!;
  const decision = {
    id: work.context.ids.next("round3-decision"),
    actorId: turn.actorId,
    offeredAt: work.now,
    legalTargets: round3LegalTargets(work.state, turn),
    passOptions: gift.kind === "box"
      ? ["pass-and-play" as const]
      : ["pass-and-lock" as const, "pass-and-play" as const],
  };
  turn.decision = decision;
  delete turn.pendingDefense;
  emit(work, "DECISION_OFFERED", {
    round: 3,
    actorId: turn.actorId,
    scheduledPlayerId: turn.scheduledPlayerId,
    legalTargets: structuredClone(decision.legalTargets),
    passOptions: decision.passOptions,
  }, {
    decidingPlayerId: turn.actorId,
    affectedPlayerIds: [turn.actorId],
    decisionId: decision.id,
  });
}

function drawRound3(work: Work): void {
  invariant(work.state.phase === "round3" && work.state.round3, "WRONG_PHASE", "Round 3 is not active.");
  const round3 = work.state.round3;
  invariant(!round3.turn, "TURN_UNRESOLVED", "Resolve the current chain before drawing again.");
  round3.pending = round3.pending.filter(id => work.state.players[id]?.status === "trading");
  invariant(round3.pending.length > 0, "NO_PENDING_PLAYERS", "No player is eligible for this draw.");
  const weighted = round3.pending.map(playerId => {
    const lastQualifyingAt = round3.lastDecisionAt[playerId] ?? round3.startedAt;
    const activeWaitMilliseconds = pauseAdjustedMilliseconds(lastQualifyingAt, work.now, work.state.pauses);
    return {
      value: playerId,
      weight: initiativeWeight(lastQualifyingAt, work.now, work.state.pauses),
      lastQualifyingAt,
      lastQualifyingEvent: round3.lastDecisionRef?.[playerId] ?? { type: "ROUND_3_STARTED" },
      activeWaitMilliseconds,
    };
  });
  const drawSample = sample(work.context, `initiative:${round3.cycle}:${round3.drawnThisCycle.length}`);
  const selected = chooseWeighted(weighted, drawSample);
  round3.pending = round3.pending.filter(id => id !== selected);
  round3.drawnThisCycle.push(selected);
  round3.scheduledPlayerId = selected;
  const currentOdds = Object.fromEntries(
    Object.values(work.state.gifts)
      .filter((gift): gift is OrdinaryGiftState => gift.kind === "ordinary" && Boolean(gift.lock && !gift.lock.locked))
      .map(gift => [gift.id, gift.lock!.base]),
  );
  round3.turn = {
    chainId: work.context.ids.next("round3-chain"),
    scheduledPlayerId: selected,
    actorId: selected,
    successfulSwaps: 0,
    giftTakeCounts: {},
    colorsTakenByActor: {},
    currentOdds,
  };
  emit(work, "INITIATIVE_DRAWN", {
    cycle: round3.cycle,
    eligible: weighted.map(item => ({
      playerId: item.value,
      lastQualifyingAt: item.lastQualifyingAt,
      lastQualifyingEvent: item.lastQualifyingEvent,
      activeWaitMilliseconds: item.activeWaitMilliseconds,
      weight: item.weight,
    })),
    totalWeight: weighted.reduce((sum, item) => sum + item.weight, 0),
    sample: drawSample,
    selectedPlayerId: selected,
    cyclePosition: round3.drawnThisCycle.length,
  }, { affectedPlayerIds: weighted.map(item => item.value) });
  offerRound3Decision(work);
}

function rememberBox(state: GameState, playerId: PlayerId, giftId: GiftId): void {
  const gift = state.gifts[giftId];
  if (gift?.kind !== "box") return;
  const player = state.players[playerId]!;
  if (!player.knownBoxes.includes(gift.color)) player.knownBoxes.push(gift.color);
}

function invalidatePoolPicks(work: Work, playerId: PlayerId, removed = false): void {
  if (work.state.pool.status !== "open") return;
  const poolRevision = work.state.pool.revision + 1;
  for (const slots of Object.values(work.state.pool.slotsByPlayer)) {
    for (const slot of slots) {
      const prior = slot.targetPlayerId;
      if (!prior || (prior !== playerId && (!removed || slot.bettorId !== playerId))) continue;
      const sequence = work.state.pool.nextSequence++;
      delete slot.targetPlayerId;
      delete slot.placedAt;
      delete slot.prioritySequence;
      slot.updatedAt = work.now;
      slot.editSequence = sequence;
      work.state.pool.revision = poolRevision;
      emit(work, "POOL_PICK_INVALIDATED", {
        slotId: slot.id,
        bettorId: slot.bettorId,
        targetPlayerId: prior,
        editSequence: sequence,
        poolRevision,
        reason: removed ? prior === playerId ? "target-removed" : "bettor-removed" : "target-locked",
      }, { visibility: "player-private", privatePlayerId: slot.bettorId, affectedPlayerIds: [slot.bettorId, prior] });
    }
  }
}

function lockPlayer(
  work: Work,
  playerId: PlayerId,
  giftId: GiftId,
  cause: Exclude<LockCause, "last-gift">,
): void {
  const gift = work.state.gifts[giftId];
  invariant(gift?.kind === "ordinary" && gift.lock, "BOX_CANNOT_LOCK", "Mystery Boxes always stay unlocked.");
  const player = work.state.players[playerId]!;
  player.status = "locked";
  player.lockedGiftId = giftId;
  player.lockedAt = work.now;
  gift.lock.locked = true;
  gift.lock.lockedAt = work.now;
  gift.lock.cause = cause;
  if (work.state.round3) work.state.round3.pending = work.state.round3.pending.filter(id => id !== playerId);
  emit(work, "GIFT_LOCKED", { playerId, giftId, cause, lockOdds: work.state.round3?.turn?.currentOdds[giftId] ?? gift.lock.base }, {
    affectedPlayerIds: [playerId],
    affectedGiftIds: [giftId],
  });
  invalidatePoolPicks(work, playerId);
}

function applyCarryover(work: Work, turn: Round3Turn, preserveOdds: boolean): void {
  for (const giftId of Object.keys(turn.giftTakeCounts).sort()) {
    if ((turn.giftTakeCounts[giftId] ?? 0) <= 0) continue;
    const holder = work.state.holderByGift[giftId];
    const stillTrading = holder?.kind === "player" && work.state.players[holder.playerId]?.status === "trading";
    if (!stillTrading && !(preserveOdds && holder?.kind === "host")) continue;
    const gift = work.state.gifts[giftId];
    if (gift?.kind !== "ordinary" || !gift.lock || gift.lock.locked) continue;
    const before = gift.lock.base;
    const current = turn.currentOdds[giftId] ?? before;
    gift.lock.base = preserveOdds ? current : turnCarryover(before, current, gift.lock.s, gift.lock.w);
    emit(work, "LOCK_ODDS_CHANGED", {
      giftId,
      trigger: preserveOdds ? "host-trade-carryover" : "turn-carryover",
      baseBefore: before,
      currentBefore: current,
      baseAfter: gift.lock.base,
      s: gift.lock.s,
      w: gift.lock.w,
    }, { visibility: "host", affectedGiftIds: [giftId] });
  }
}

function closeExchange(work: Work): void {
  const round3 = work.state.round3!;
  delete round3.turn;
  delete round3.scheduledPlayerId;
  work.state.pool.status = "frozen";
  work.state.pool.closedAt = work.now;
  work.state.pool.revision += 1;
  work.state.phase = "reveal";
  work.state.phaseStartedAt = work.now;
  work.state.settlement = { revealed: false };
  emit(work, "POOL_CLOSED", {
    poolRevision: work.state.pool.revision,
    closedAt: work.now,
  });
  emit(work, "EXCHANGE_CLOSED", {
    finalHoldings: structuredClone(work.state.holderByGift),
    reason: "all-active-players-locked-or-holding-boxes",
  });
  emit(work, "PHASE_CHANGED", { from: "round3", to: "reveal" });
}

function applyCycleIncrease(work: Work): void {
  const { state } = work;
  const round3 = state.round3!;
  const increases = Object.keys(state.gifts).sort((left, right) => left.localeCompare(right)).flatMap(giftId => {
    const gift = state.gifts[giftId];
    const holder = state.holderByGift[giftId];
    if (gift?.kind !== "ordinary" || gift.lock?.locked) return [];
    if (holder?.kind !== "host" && (holder?.kind !== "player" || state.players[holder.playerId]?.status !== "trading")) return [];
    const lock = gift.lock;
    invariant(lock, "LOCK_PARAMETERS_MISSING", "Round 3 ordinary gifts need lock parameters.");
    const draw = sample(work.context, `cycle-increase:${round3.cycle}:${giftId}`);
    const delta = cycleIncrease(draw, lock.factor, round3.cycle);
    return [{ giftId, holder, lock, sample: draw, before: lock.base, after: lock.base + delta, delta }];
  });
  for (const result of increases) {
    result.lock.base = result.after;
    emit(work, "LOCK_ODDS_CHANGED", {
      giftId: result.giftId,
      trigger: "cycle-increase",
      cycle: round3.cycle,
      sample: result.sample,
      before: result.before,
      increase: result.delta,
      after: result.after,
      factor: result.lock.factor,
    }, { visibility: "host", affectedGiftIds: [result.giftId] });
  }
  for (const result of increases) {
    if (result.after >= 100 && result.holder.kind === "player") {
      lockPlayer(work, result.holder.playerId, result.giftId, "cycle");
    }
  }
  emit(work, "CYCLE_COMPLETED", { cycle: round3.cycle, increasedGiftIds: increases.map(result => result.giftId) }, { visibility: "host" });
  if (exchangeShouldClose(work.state)) {
    closeExchange(work);
    return;
  }
  round3.cycle += 1;
  round3.pending = activePlayerIds(work.state);
  round3.drawnThisCycle = [];
}

function endRound3Turn(work: Work, preserveOdds = false): void {
  const round3 = work.state.round3!;
  const turn = round3.turn!;
  applyCarryover(work, turn, preserveOdds);
  emit(work, "ROUND_3_TURN_ENDED", {
    scheduledPlayerId: turn.scheduledPlayerId,
    successfulSwaps: turn.successfulSwaps,
    giftTakeCounts: structuredClone(turn.giftTakeCounts),
  }, { affectedPlayerIds: [turn.scheduledPlayerId], chainId: turn.chainId });
  delete round3.turn;
  delete round3.scheduledPlayerId;
  round3.pending = round3.pending.filter(id => work.state.players[id]?.status === "trading");
  if (exchangeShouldClose(work.state)) {
    closeExchange(work);
    return;
  }
  if (round3.pending.length === 0) applyCycleIncrease(work);
}

function completeRound3Swap(work: Work, target: TargetRef, originatingDecisionId: string): void {
  const round3 = work.state.round3!;
  const turn = round3.turn!;
  const attackerId = turn.actorId;
  const attackerGiftId = giftOfPlayer(work.state, attackerId);
  invariant(attackerGiftId, "ACTOR_GIFT_MISSING", "The attacker must hold a gift.");
  const defenderId = target.kind === "player" ? target.playerId : undefined;
  const targetGiftId = target.giftId;
  const targetGift = work.state.gifts[targetGiftId]!;
  const holdersBefore = {
    attackerGift: structuredClone(work.state.holderByGift[attackerGiftId]),
    targetGift: structuredClone(work.state.holderByGift[targetGiftId]),
  };
  exchangeGiftHolders(work.state, attackerGiftId, targetGiftId);
  turn.successfulSwaps += 1;
  if (targetGift.kind === "box") {
    const colors = turn.colorsTakenByActor[attackerId] ?? [];
    if (!colors.includes(targetGift.color)) colors.push(targetGift.color);
    turn.colorsTakenByActor[attackerId] = colors;
  }
  rememberBox(work.state, attackerId, targetGiftId);
  if (defenderId) rememberBox(work.state, defenderId, attackerGiftId);
  round3.lastDecisionAt[attackerId] = work.now;
  (round3.lastDecisionRef ??= {})[attackerId] = { type: "SWAP_COMPLETED", decisionId: originatingDecisionId };
  emit(work, "SWAP_COMPLETED", {
    attackerId,
    displacedPlayerId: defenderId,
    target,
    targetGiftId,
    handedGiftId: attackerGiftId,
    holdersBefore,
    holdersAfter: {
      attackerGift: structuredClone(work.state.holderByGift[attackerGiftId]),
      targetGift: structuredClone(work.state.holderByGift[targetGiftId]),
    },
    successfulSwapCount: turn.successfulSwaps,
  }, {
    affectedPlayerIds: defenderId ? [attackerId, defenderId] : [attackerId],
    affectedGiftIds: [attackerGiftId, targetGiftId],
    decisionId: originatingDecisionId,
  });

  if (targetGift.kind === "ordinary") {
    invariant(targetGift.lock, "LOCK_PARAMETERS_MISSING", "Round 3 ordinary gifts need lock parameters.");
    const postCount = (turn.giftTakeCounts[targetGiftId] ?? 0) + 1;
    turn.giftTakeCounts[targetGiftId] = postCount;
    const draw = sample(work.context, `take-increase:${turn.chainId}:${turn.successfulSwaps}:${targetGiftId}:${postCount}`);
    const before = currentOddsForGift(work.state, turn, targetGiftId);
    const increase = takeIncrease(draw, targetGift.lock.factor, postCount, turn.successfulSwaps);
    const after = before + increase;
    turn.currentOdds[targetGiftId] = after;
    emit(work, "LOCK_ODDS_CHANGED", {
      giftId: targetGiftId,
      trigger: target.kind === "host" ? "successful-host-take" : "successful-player-take",
      sample: draw,
      before,
      increase,
      after,
      successfulSwapCount: turn.successfulSwaps,
      giftTakeCount: postCount,
      factor: targetGift.lock.factor,
    }, { affectedGiftIds: [targetGiftId], decisionId: originatingDecisionId });
    if (after >= 100) lockPlayer(work, attackerId, targetGiftId, "take");
  }

  if (defenderId) {
    turn.lastSuccessfulSwap = { attackerId, displacedId: defenderId, takenGiftId: targetGiftId, handedGiftId: attackerGiftId };
  }
  if (target.kind === "host" || exchangeShouldClose(work.state)) {
    endRound3Turn(work, target.kind === "host");
    return;
  }
  turn.actorId = target.playerId;
  offerRound3Decision(work);
}

function findTargetPreview(turn: Round3Turn, target: GameCommand & { type: "ROUND_3_TAKE" }): TargetPreview | undefined {
  return turn.decision?.legalTargets.find(preview => preview.target.kind === target.target.kind && (
    preview.target.kind === "player" && target.target.kind === "player"
      ? preview.target.playerId === target.target.playerId
      : preview.target.kind === "host" && target.target.kind === "host" && preview.target.slotId === target.target.slotId
  ));
}

function round3Take(work: Work, command: Extract<GameCommand, { type: "ROUND_3_TAKE" }>): void {
  invariant(work.state.phase === "round3" && work.state.round3?.turn?.decision, "WRONG_PROMPT", "No Round 3 take decision is pending.");
  const turn = work.state.round3.turn!;
  const decision = turn.decision!;
  const preview = findTargetPreview(turn, command);
  invariant(preview, "ILLEGAL_TARGET", "That target is not available for this decision.");
  const actorId = turn.actorId;
  const actorGiftId = giftOfPlayer(work.state, actorId)!;
  emit(work, "TAKE_ATTEMPTED", {
    attackerId: actorId,
    target: structuredClone(preview.target),
    handedGiftId: actorGiftId,
    displayedOdds: {
      defensiveOfferProbability: preview.defensiveOfferProbability,
      takeLockProbabilityIfSwapGoesThrough: preview.target.kind === "host"
        ? takeLockOddsForGift(work.state, preview.target.giftId) : preview.takeLockProbabilityIfSwapGoesThrough,
    },
  }, {
    decidingPlayerId: actorId,
    affectedPlayerIds: preview.target.kind === "player" ? [actorId, preview.target.playerId] : [actorId],
    affectedGiftIds: [actorGiftId, preview.target.giftId],
    decisionId: decision.id,
  });
  if (preview.target.kind === "player" && work.state.gifts[preview.target.giftId]?.kind === "ordinary") {
    const roll = sample(work.context, `defense:${turn.chainId}:${decision.id}:${preview.target.giftId}`);
    const hit = roll < preview.defensiveOfferProbability;
    emit(work, "DEFENSE_ROLLED", {
      attackerId: actorId,
      defenderId: preview.target.playerId,
      giftId: preview.target.giftId,
      probability: preview.defensiveOfferProbability,
      roll,
      hit,
    }, {
      affectedPlayerIds: [actorId, preview.target.playerId],
      affectedGiftIds: [preview.target.giftId],
      decisionId: decision.id,
    });
    if (hit) {
      const defenseId = work.context.ids.next("defense-decision");
      turn.pendingDefense = {
        id: defenseId,
        originatingDecisionId: decision.id,
        offeredAt: work.now,
        attackerId: actorId,
        defenderId: preview.target.playerId,
        targetGiftId: preview.target.giftId,
        handedGiftId: actorGiftId,
        defenseOdds: preview.defensiveOfferProbability,
        takeLockProbabilityIfSwapGoesThrough: preview.takeLockProbabilityIfSwapGoesThrough,
        roll,
      };
      delete turn.decision;
      emit(work, "DEFENSIVE_DECISION_OFFERED", {
        attackerId: actorId,
        defenderId: preview.target.playerId,
        targetGiftId: preview.target.giftId,
        choices: ["lock", "allow"],
        roll,
      }, {
        decidingPlayerId: preview.target.playerId,
        affectedPlayerIds: [actorId, preview.target.playerId],
        affectedGiftIds: [preview.target.giftId],
        decisionId: defenseId,
        causationId: decision.id,
      });
      return;
    }
  }
  delete turn.decision;
  completeRound3Swap(work, preview.target, decision.id);
}

function resolveDefense(work: Work, choice: "lock" | "allow"): void {
  invariant(work.state.phase === "round3" && work.state.round3?.turn?.pendingDefense, "NO_DEFENSE_PENDING", "No defensive lock decision is pending.");
  const turn = work.state.round3.turn!;
  const defense = turn.pendingDefense!;
  work.state.round3.lastDecisionAt[defense.defenderId] = work.now;
  work.state.round3.lastDecisionAt[defense.attackerId] = work.now;
  const decisionRefs = work.state.round3.lastDecisionRef ??= {};
  decisionRefs[defense.defenderId] = { type: "DEFENSIVE_DECISION_RESOLVED", decisionId: defense.id };
  decisionRefs[defense.attackerId] = { type: "DEFENSIVE_DECISION_RESOLVED", decisionId: defense.id };
  emit(work, "DEFENSIVE_DECISION_RESOLVED", {
    attackerId: defense.attackerId,
    defenderId: defense.defenderId,
    targetGiftId: defense.targetGiftId,
    choice,
    offeredAt: defense.offeredAt,
    resolvedAt: work.now,
  }, {
    decidingPlayerId: defense.defenderId,
    affectedPlayerIds: [defense.attackerId, defense.defenderId],
    affectedGiftIds: [defense.targetGiftId],
    decisionId: defense.id,
    causationId: defense.originatingDecisionId,
  });
  delete turn.pendingDefense;
  if (choice === "lock") {
    lockPlayer(work, defense.defenderId, defense.targetGiftId, "defensive");
    turn.actorId = defense.attackerId;
    if (exchangeShouldClose(work.state)) {
      endRound3Turn(work);
      return;
    }
    offerRound3Decision(work);
    return;
  }
  completeRound3Swap(work, {
    kind: "player",
    playerId: defense.defenderId,
    giftId: defense.targetGiftId,
  }, defense.originatingDecisionId);
}

function passRound3(work: Work, lock: boolean): void {
  invariant(work.state.phase === "round3" && work.state.round3?.turn?.decision, "WRONG_PROMPT", "No Round 3 gift decision is pending.");
  const round3 = work.state.round3;
  const turn = round3.turn!;
  const decision = turn.decision!;
  const actorId = turn.actorId;
  const giftId = giftOfPlayer(work.state, actorId);
  invariant(giftId, "ACTOR_GIFT_MISSING", "The decision-maker must hold a gift.");
  const gift = work.state.gifts[giftId]!;
  if (lock) invariant(gift.kind === "ordinary", "BOX_CANNOT_LOCK", "A Mystery Box holder can only Pass and play.");
  round3.lastDecisionAt[actorId] = work.now;
  (round3.lastDecisionRef ??= {})[actorId] = { type: "DECISION_RESOLVED", decisionId: decision.id };
  emit(work, "DECISION_RESOLVED", {
    round: 3,
    actorId,
    action: lock ? "pass-and-lock" : "pass-and-play",
    giftId,
  }, { decidingPlayerId: actorId, affectedPlayerIds: [actorId], affectedGiftIds: [giftId], decisionId: decision.id });
  delete turn.decision;
  if (lock) lockPlayer(work, actorId, giftId, "pass");
  endRound3Turn(work);
}

function cancelDecision(work: Work, playerId: PlayerId, actorId: PlayerId, decisionId: string, offeredAt: string): void {
  emit(work, "DECISION_CANCELED", { actorId, playerId, offeredAt, canceledAt: work.now, reason: "player-removed" }, {
    decidingPlayerId: actorId,
    decisionId,
    affectedPlayerIds: [...new Set([actorId, playerId])],
  });
}

function removeOpeningPlayer(work: Work, playerId: PlayerId): void {
  const opening = work.state.opening!;
  const index = opening.order.indexOf(playerId);
  invariant(index >= 0, "OPENING_PLAYER_MISSING", "The removed player must be in the opening order.");
  opening.order.splice(index, 1);
  if (index < opening.cursor) opening.cursor -= 1;
  if (opening.called?.playerId === playerId) {
    cancelDecision(work, playerId, playerId, opening.called.decisionId, opening.called.calledAt);
    delete opening.called;
  }
  if (!opening.called && opening.cursor < opening.order.length) callOpening(work);
}

function removeRound2Player(work: Work, playerId: PlayerId, giftId?: GiftId): void {
  const round2 = work.state.round2!;
  const index = round2.order.indexOf(playerId);
  if (index >= 0) {
    round2.order.splice(index, 1);
    if (index < round2.cursor) round2.cursor -= 1;
  }
  if (giftId && round2.shieldGiftId === giftId) {
    delete round2.shieldGiftId;
    emit(work, "SHIELD_CLEARED", { giftId }, { affectedGiftIds: [giftId] });
  }
  const turn = round2.turn;
  if (!turn) return;
  const { actorId, decision, scheduledPlayerId } = turn;
  if (actorId === playerId || scheduledPlayerId === playerId) {
    cancelDecision(work, playerId, actorId, decision.id, decision.offeredAt);
    endRound2Turn(work, scheduledPlayerId !== playerId);
  } else if (giftId && decision.legalGiftIds.includes(giftId)) {
    cancelDecision(work, playerId, actorId, decision.id, decision.offeredAt);
    offerRound2Decision(work);
  }
}

function removeRound3Player(work: Work, playerId: PlayerId, giftId?: GiftId): void {
  const round3 = work.state.round3!;
  round3.pending = round3.pending.filter(id => id !== playerId);
  invalidatePoolPicks(work, playerId, true);
  const turn = round3.turn;
  if (!turn) {
    if (exchangeShouldClose(work.state)) closeExchange(work);
    else if (!round3.pending.length) applyCycleIncrease(work);
    return;
  }

  const decision = turn.pendingDefense ?? turn.decision!;
  const deciderId = turn.pendingDefense?.defenderId ?? turn.actorId;
  if (giftId) delete turn.currentOdds[giftId];
  if (turn.scheduledPlayerId === playerId || turn.actorId === playerId || exchangeShouldClose(work.state)) {
    cancelDecision(work, playerId, deciderId, decision.id, decision.offeredAt);
    endRound3Turn(work);
  } else if (turn.pendingDefense?.defenderId === playerId) {
    cancelDecision(work, playerId, deciderId, decision.id, decision.offeredAt);
    offerRound3Decision(work);
  } else if (turn.decision && giftId) {
    const actorGiftId = giftOfPlayer(work.state, turn.actorId);
    const actorCanTradeWithHost = actorGiftId && work.state.gifts[actorGiftId]?.kind !== "box";
    if (actorCanTradeWithHost || turn.decision.legalTargets.some(({ target }) => target.giftId === giftId)) {
      cancelDecision(work, playerId, deciderId, decision.id, decision.offeredAt);
      offerRound3Decision(work);
    }
  }
}

function removePlayer(work: Work, playerId: PlayerId): void {
  const { state } = work;
  invariant(state.phase !== "reveal" && state.phase !== "finished", "PLAYER_REMOVAL_CLOSED", "Players can be removed until the exchange closes.");
  const player = state.players[playerId];
  invariant(player && !player.removedAt, "PLAYER_NOT_FOUND", "Choose a player in this game.");
  invariant(state.phase === "lobby" || state.phase === "round3" || state.playerOrder.length > 1, "LAST_PLAYER", "Keep at least one player until Round 3 begins.");

  player.removedAt = work.now;
  state.playerOrder = state.playerOrder.filter(id => id !== playerId);
  const giftId = giftOfPlayer(state, playerId);
  let hostSlotId: HostSlotId | undefined;
  let retiredWrapped: OrdinaryGiftState | undefined;
  let releasedLock: { cause?: string; lockedAt?: string; baseBefore: number; baseAfter: number } | undefined;
  if (giftId) {
    hostSlotId = `host-removed-${playerId}`;
    state.holderByGift[giftId] = { kind: "host", slotId: hostSlotId };
    const gift = state.gifts[giftId];
    if (gift?.kind === "ordinary" && gift.lock?.locked) {
      releasedLock = {
        cause: gift.lock.cause,
        lockedAt: gift.lock.lockedAt,
        baseBefore: gift.lock.base,
        baseAfter: Math.min(gift.lock.base, 100),
      };
      gift.lock.base = releasedLock.baseAfter;
      gift.lock.locked = false;
      delete gift.lock.lockedAt;
      delete gift.lock.cause;
    }
  } else if (state.phase === "opening") {
    retiredWrapped = Object.values(state.gifts)
      .filter((gift): gift is OrdinaryGiftState => gift.kind === "ordinary" && state.holderByGift[gift.id]?.kind === "wrapped")
      .sort((left, right) => right.wrappedNumber - left.wrappedNumber)[0];
    invariant(retiredWrapped, "WRAPPED_GIFT_MISSING", "An unopened player needs a wrapped gift to set aside.");
    delete state.gifts[retiredWrapped.id];
    delete state.holderByGift[retiredWrapped.id];
  }
  const affectedGiftId = giftId ?? retiredWrapped?.id;
  emit(work, "PLAYER_REMOVED", {
    playerId,
    giftId,
    hostSlotId,
    releasedLock,
    retiredWrappedGiftId: retiredWrapped?.id,
    retiredWrappedNumber: retiredWrapped?.wrappedNumber,
  }, { affectedPlayerIds: [playerId], affectedGiftIds: affectedGiftId ? [affectedGiftId] : undefined });

  if (state.phase === "opening") removeOpeningPlayer(work, playerId);
  if (state.phase === "round2") removeRound2Player(work, playerId, giftId);
  if (state.phase === "round3") removeRound3Player(work, playerId, giftId);
}

function pauseGame(work: Work): void {
  invariant(!work.state.pausedAt, "ALREADY_PAUSED", "The game is already paused.");
  invariant(!["lobby", "finished"].includes(work.state.phase), "WRONG_PHASE", "This phase cannot be paused.");
  work.state.pausedAt = work.now;
  work.state.pauses.push({ startedAt: work.now });
  emit(work, "GAME_PAUSED", { startedAt: work.now });
}

function resumeGame(work: Work): void {
  invariant(work.state.pausedAt, "NOT_PAUSED", "The game is not paused.");
  const interval = work.state.pauses[work.state.pauses.length - 1];
  invariant(interval && !interval.endedAt, "PAUSE_HISTORY_INVALID", "The current pause interval is unavailable.");
  interval.endedAt = work.now;
  const startedAt = work.state.pausedAt;
  delete work.state.pausedAt;
  emit(work, "GAME_RESUMED", { startedAt, endedAt: work.now, durationMilliseconds: Date.parse(work.now) - Date.parse(startedAt) });
}

function revealBoxes(work: Work): void {
  invariant(work.state.phase === "reveal" && work.state.settlement && !work.state.settlement.revealed, "WRONG_PHASE", "The boxes are not awaiting reveal.");
  const boxContents = work.state.boxContents;
  invariant(boxContents, "BOX_ASSIGNMENT_REQUIRED", "The Mystery Box assignment is unavailable.");
  const zonkColor: BoxColor = boxContents.red === "zonk" ? "red" : "blue";
  const zonkGift = boxGiftId(work.state, zonkColor);
  const zonkHolder = structuredClone(work.state.holderByGift[zonkGift]) as Holder;
  let poolWinnerId: PlayerId | undefined;
  let winningSlotId: string | undefined;
  let noWinnerReason: "host-held-zonk" | "no-correct-pick" | undefined;
  if (zonkHolder.kind === "host") {
    noWinnerReason = "host-held-zonk";
  } else if (zonkHolder.kind === "player") {
    const correct = Object.values(work.state.pool.slotsByPlayer)
      .flat()
      .filter(slot => slot.targetPlayerId === zonkHolder.playerId && slot.prioritySequence !== undefined)
      .sort((a, b) => a.prioritySequence! - b.prioritySequence!);
    const winning = correct[0];
    if (winning) {
      poolWinnerId = winning.bettorId;
      winningSlotId = winning.id;
    } else {
      noWinnerReason = "no-correct-pick";
    }
  }
  work.state.settlement = {
    revealed: true,
    revealedAt: work.now,
    zonkColor,
    zonkHolder,
    poolWinnerId,
    winningSlotId,
    noWinnerReason,
  };
  emit(work, "BOXES_REVEALED", {
    contents: structuredClone(boxContents),
    holders: {
      red: structuredClone(work.state.holderByGift[boxGiftId(work.state, "red")]),
      blue: structuredClone(work.state.holderByGift[boxGiftId(work.state, "blue")]),
    },
  }, { affectedGiftIds: [boxGiftId(work.state, "red"), boxGiftId(work.state, "blue")] });
  emit(work, "POOL_SETTLED", {
    zonkHolder,
    poolWinnerId,
    noWinnerReason,
  }, { affectedPlayerIds: poolWinnerId ? [poolWinnerId] : undefined });
}

function chooseHostPrize(work: Work, slotId: PrizeHostSlotId): void {
  invariant(work.state.phase === "reveal" && work.state.settlement?.revealed, "WRONG_PHASE", "Reveal the boxes before recording the prize.");
  invariant(slotId === "host-a" || slotId === "host-b", "INVALID_PRIZE_SLOT", "Choose one of the two original host prize slots.");
  const winnerId = work.state.settlement.poolWinnerId;
  invariant(winnerId, "NO_POOL_WINNER", "There is no direct pool winner for this game.");
  const giftId = giftInHostSlot(work.state, slotId);
  invariant(giftId, "HOST_SLOT_EMPTY", "That host slot has no gift.");
  work.state.settlement.chosenHostSlotId = slotId;
  work.state.settlement.prizeGiftId = giftId;
  work.state.phase = "finished";
  work.state.phaseStartedAt = work.now;
  emit(work, "PRIZE_DISPOSITION_RECORDED", { poolWinnerId: winnerId, slotId, giftId, kind: "direct-winner-choice" }, {
    affectedPlayerIds: [winnerId],
    affectedGiftIds: [giftId],
  });
  emit(work, "GAME_FINISHED", { finishedAt: work.now });
  emit(work, "PHASE_CHANGED", { from: "reveal", to: "finished" });
}

function recordFallback(work: Work, value: string): void {
  invariant(work.state.phase === "reveal" && work.state.settlement?.revealed, "WRONG_PHASE", "Reveal the boxes before recording a fallback.");
  invariant(!work.state.settlement.poolWinnerId, "POOL_WINNER_EXISTS", "Record the direct winner's host-gift choice instead.");
  const disposition = value.trim();
  invariant(disposition.length > 0, "FALLBACK_REQUIRED", "Describe the host's fallback prize disposition.");
  work.state.settlement.fallbackDisposition = disposition;
  work.state.phase = "finished";
  work.state.phaseStartedAt = work.now;
  emit(work, "PRIZE_DISPOSITION_RECORDED", { kind: "host-fallback", disposition });
  emit(work, "GAME_FINISHED", { finishedAt: work.now });
  emit(work, "PHASE_CHANGED", { from: "reveal", to: "finished" });
}

export function applyGameCommand(state: GameState, command: GameCommand, context: EngineContext): EngineResult {
  requireVersion(state, command.expectedVersion);
  const next = cloneState(state);
  const work: Work = {
    state: next,
    events: [],
    commandId: command.commandId,
    principal: { role: "host" },
    now: context.clock.now(),
    context,
  };
  if (next.pausedAt && !["RESUME_GAME", "PAUSE_GAME", "RENAME_PLAYER", "RENAME_GIFT"].includes(command.type)) {
    requireHostPlayable(work);
  }
  switch (command.type) {
    case "SET_BOX_ASSIGNMENT": setBoxAssignment(work, command.zonkColor); break;
    case "RENAME_PLAYER": renamePlayer(work, command.playerId, command.name); break;
    case "RENAME_GIFT": renameGift(work, command.giftId, command.name); break;
    case "REMOVE_PLAYER": removePlayer(work, command.playerId); break;
    case "START_OPENING": startOpening(work); break;
    case "CALL_OPENING": callOpening(work); break;
    case "CONFIRM_OPENING": confirmOpening(work, command.giftId, command.revealedName); break;
    case "START_ROUND_2": startRound2(work); break;
    case "ROUND_2_SWAP": round2Swap(work, command.targetGiftId); break;
    case "ROUND_2_PASS": round2Pass(work); break;
    case "START_ROUND_3": startRound3(work); break;
    case "DRAW_ROUND_3": drawRound3(work); break;
    case "ROUND_3_TAKE": round3Take(work, command); break;
    case "RESOLVE_DEFENSE": resolveDefense(work, command.choice); break;
    case "PASS_AND_LOCK": passRound3(work, true); break;
    case "PASS_AND_PLAY": passRound3(work, false); break;
    case "PAUSE_GAME": pauseGame(work); break;
    case "RESUME_GAME": resumeGame(work); break;
    case "REVEAL_BOXES": revealBoxes(work); break;
    case "CHOOSE_HOST_PRIZE": chooseHostPrize(work, command.slotId); break;
    case "RECORD_FALLBACK": recordFallback(work, command.disposition); break;
    case "ANNOTATE_CORRECTION": {
      const note = command.note.trim();
      invariant(note.length > 0, "CORRECTION_NOTE_REQUIRED", "A correction note is required.");
      emit(work, "CORRECTION_ANNOTATED", { originalEventId: command.originalEventId, note }, { visibility: "host", causationId: command.originalEventId });
      break;
    }
  }
  next.version += 1;
  checkpoint(work);
  assertGameInvariants(next);
  return { state: next, events: work.events };
}

export function undoLastHostAction(
  state: GameState,
  input: { commandId: string; expectedVersion: number },
  frame: HostUndoFrame | undefined,
  context: EngineContext,
): EngineResult {
  requireVersion(state, input.expectedVersion);
  invariant(frame && frame.before.version + 1 === state.version && !state.settlement?.revealed,
    "UNDO_UNAVAILABLE", "There is no recent game action to undo.");
  const now = context.clock.now();
  const next = cloneState(frame.before);
  next.version = state.version + 1;
  for (const [id, player] of Object.entries(next.players)) {
    const current = state.players[id];
    if (current) player.knownBoxes = [...new Set([...player.knownBoxes, ...current.knownBoxes])];
  }

  const priorSlots = new Map(Object.values(next.pool.slotsByPlayer).flat().map((slot) => [slot.id, slot]));
  next.pool.slotsByPlayer = structuredClone(state.pool.slotsByPlayer);
  next.pool.nextSequence = state.pool.nextSequence;
  const currentSlots = new Map(Object.values(next.pool.slotsByPlayer).flat().map((slot) => [slot.id, slot]));
  const restored: PoolSlot[] = [];
  for (const { slotId, editSequence } of frame.invalidatedPicks) {
    const prior = priorSlots.get(slotId);
    const current = currentSlots.get(slotId);
    if (!prior?.targetPlayerId || !current || current.targetPlayerId || current.editSequence !== editSequence) continue;
    Object.assign(current, prior, { updatedAt: now, editSequence: next.pool.nextSequence++ });
    restored.push(current);
  }
  next.pool.revision = state.pool.revision + (restored.length || next.pool.status !== state.pool.status ? 1 : 0);

  const work: Work = {
    state: next,
    events: [],
    commandId: input.commandId,
    principal: { role: "host" },
    now,
    context,
  };
  const originalEventId = `evt_${state.gameId}_${frame.originalCommandId}_1`;
  emit(work, "HOST_ACTION_UNDONE", {
    originalCommandId: frame.originalCommandId,
    originalEventId,
    actionLabel: frame.actionLabel,
    publicSummary: `Host undid the last ${frame.actionLabel}.`,
    previousPoolRevision: state.pool.revision,
    poolRevision: next.pool.revision,
  }, { causationId: originalEventId });
  for (const slot of restored) {
    emit(work, "POOL_PICK_RESTORED", {
      slotId: slot.id,
      slotIndex: slot.index,
      bettorId: slot.bettorId,
      targetPlayerId: slot.targetPlayerId,
      placedAt: slot.placedAt,
      prioritySequence: slot.prioritySequence,
      updatedAt: slot.updatedAt,
      editSequence: slot.editSequence,
    }, { visibility: "player-private", privatePlayerId: slot.bettorId, affectedPlayerIds: [slot.bettorId], causationId: originalEventId });
  }
  checkpoint(work);
  assertGameInvariants(next);
  return { state: next, events: work.events };
}

export function applyPoolCommand(state: GameState, command: PoolCommand, context: EngineContext): EngineResult {
  invariant(state.pool.revision === command.expectedPoolRevision, "POOL_VERSION_CONFLICT", "The zonk pool changed. Refresh before saving this pick.");
  invariant(state.phase === "round3" && state.pool.status === "open", "POOL_CLOSED", "The zonk pool is closed.");
  const next = cloneState(state);
  const now = context.clock.now();
  const work: Work = {
    state: next,
    events: [],
    commandId: command.commandId,
    principal: { role: "player", playerId: command.playerId },
    now,
    context,
  };
  const player = next.players[command.playerId];
  invariant(player && !player.removedAt, "PLAYER_NOT_FOUND", "The signed-in player is not in this game.");
  const slots = next.pool.slotsByPlayer[command.playerId] ?? [];
  const slot = slots.find(candidate => candidate.id === command.slotId);
  invariant(slot, "POOL_SLOT_NOT_FOUND", "That pool slot does not belong to this player.");
  const newTarget = command.targetPlayerId ?? undefined;
  if (slot.targetPlayerId === newTarget) {
    emit(work, "POOL_PICK_UNCHANGED", { slotId: slot.id, targetPlayerId: newTarget, prioritySequence: slot.prioritySequence }, {
      visibility: "player-private",
      privatePlayerId: command.playerId,
      affectedPlayerIds: newTarget ? [command.playerId, newTarget] : [command.playerId],
    });
    checkpoint(work);
    assertGameInvariants(next);
    return { state: next, events: work.events };
  }
  if (newTarget) {
    invariant(newTarget !== command.playerId, "POOL_SELF_PICK", "You cannot pick yourself.");
    const target = next.players[newTarget];
    invariant(target?.status === "trading" && !target.removedAt, "POOL_TARGET_INACTIVE", "Pool targets must still be trading.");
    invariant(!slots.some(candidate => candidate.id !== slot.id && candidate.targetPlayerId === newTarget), "POOL_DUPLICATE_TARGET", "Use a different player in each pool slot.");
  }
  const priorTarget = slot.targetPlayerId;
  const editSequence = next.pool.nextSequence++;
  if (newTarget) {
    slot.targetPlayerId = newTarget;
    slot.placedAt = now;
    slot.prioritySequence = editSequence;
  } else {
    delete slot.targetPlayerId;
    delete slot.placedAt;
    delete slot.prioritySequence;
  }
  slot.updatedAt = now;
  slot.editSequence = editSequence;
  next.pool.revision += 1;
  emit(work, newTarget ? "POOL_PICK_SET" : "POOL_PICK_CLEARED", {
    slotId: slot.id,
    bettorId: command.playerId,
    priorTargetPlayerId: priorTarget,
    targetPlayerId: newTarget,
    placedAt: slot.placedAt,
    prioritySequence: slot.prioritySequence,
    editSequence,
    poolRevision: next.pool.revision,
  }, {
    visibility: "player-private",
    privatePlayerId: command.playerId,
    affectedPlayerIds: [...new Set([command.playerId, priorTarget, newTarget].filter((id): id is string => Boolean(id)))],
  });
  checkpoint(work);
  assertGameInvariants(next);
  return { state: next, events: work.events };
}

