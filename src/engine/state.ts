import { caseFold } from "unicode-case-folding";
import type {
  BoxColor,
  BoxContent,
  EventDraft,
  GameState,
  GiftId,
  Holder,
  HostSlotId,
  OrdinaryLockState,
  PauseInterval,
  Phase,
  PlayerId,
  PoolSlot,
  PoolState,
  ReplayProjection,
  SecretReplayProjection,
  SettlementState,
  TargetRef,
} from "../shared/domain";
import { LAST_ORDINARY_GIFT_LOCKED_REASON } from "../shared/domain";
import { RuleError, invariant } from "./errors";
import {
  calculateLockParameters,
  chooseWeighted,
  cycleIncrease,
  initiativeWeight,
  LOWEST_UNTAKEN_BONUS_LOCK_INITIALIZATION,
  pauseAdjustedMilliseconds,
  takeIncrease,
  takeLockPreview,
  turnCarryover,
  UNTAKEN_BONUS_LOCK_INITIALIZATION,
} from "./math";

export function cloneState(state: GameState): GameState {
  return structuredClone(state);
}

export function normalizePlayerName(value: string): string {
  return caseFold(value.trim().normalize("NFKC")).normalize("NFKC");
}

export function giftOfPlayer(state: GameState, playerId: PlayerId): GiftId | undefined {
  return Object.entries(state.holderByGift).find(([, holder]) =>
    holder.kind === "player" && holder.playerId === playerId,
  )?.[0];
}

export function giftInHostSlot(state: GameState, slotId: HostSlotId): GiftId | undefined {
  return Object.entries(state.holderByGift).find(([, holder]) =>
    holder.kind === "host" && holder.slotId === slotId,
  )?.[0];
}

export function playerHoldingGift(state: GameState, giftId: GiftId): PlayerId | undefined {
  const holder = state.holderByGift[giftId];
  return holder?.kind === "player" ? holder.playerId : undefined;
}

export function boxGiftId(state: GameState, color: BoxColor): GiftId {
  const found = Object.values(state.gifts).find(gift => gift.kind === "box" && gift.color === color);
  if (!found) throw new RuleError("BOX_MISSING", `The ${color} Mystery Box is missing.`);
  return found.id;
}

export function exchangeGiftHolders(state: GameState, first: GiftId, second: GiftId): void {
  const firstHolder = state.holderByGift[first];
  const secondHolder = state.holderByGift[second];
  invariant(firstHolder && secondHolder, "GIFT_HOLDER_MISSING", "Every exchanged gift must have a holder.");
  state.holderByGift[first] = secondHolder;
  state.holderByGift[second] = firstHolder;
}

export function activePlayerIds(state: GameState): PlayerId[] {
  return state.playerOrder.filter(id => state.players[id]?.status === "trading");
}

export function takeLockOddsForGift(state: GameState, giftId: GiftId): number {
  const gift = state.gifts[giftId];
  const turn = state.round3?.turn;
  if (gift?.kind !== "ordinary" || !gift.lock || !turn) return 0;
  return takeLockPreview(turn.currentOdds[giftId] ?? gift.lock.base, gift.lock.factor,
    turn.giftTakeCounts[giftId] ?? 0, turn.successfulSwaps);
}

export function exchangeShouldClose(state: GameState): boolean {
  return activePlayerIds(state).every(playerId => {
    const giftId = giftOfPlayer(state, playerId);
    return giftId !== undefined && state.gifts[giftId]?.kind === "box";
  });
}

export function buildReplayProjection(state: GameState): ReplayProjection {
  const tokens = Object.fromEntries(
    state.playerOrder.map(id => [id, state.players[id]!.tokens]),
  ) as Record<PlayerId, number>;
  const round2Counts = Object.fromEntries(
    Object.values(state.gifts)
      .filter(gift => gift.kind === "ordinary")
      .map(gift => [gift.id, structuredClone(gift.round2)]),
  );
  const lockState = Object.fromEntries(
    Object.values(state.gifts)
      .filter(gift => gift.kind === "ordinary")
      .map(gift => [gift.id, gift.lock ? structuredClone(gift.lock) : undefined]),
  );
  return {
    phase: state.phase,
    gameVersion: state.version,
    poolRevision: state.pool.revision,
    holders: structuredClone(state.holderByGift),
    tokens,
    shieldGiftId: state.round2?.shieldGiftId,
    round2Counts,
    lockState,
    pending: [...(state.round3?.pending ?? [])],
    lastDecisionAt: structuredClone(state.round3?.lastDecisionAt ?? {}),
    poolSlots: structuredClone(state.pool.slotsByPlayer),
    settlement: state.settlement ? structuredClone(state.settlement) : undefined,
  };
}

export function buildSecretReplayProjection(state: GameState): SecretReplayProjection {
  return {
    boxContents: state.boxContents ? structuredClone(state.boxContents) : undefined,
  };
}

interface EventReplayWork {
  created: boolean;
  phase: Phase;
  gameVersion: number;
  poolRevision: number;
  poolStatus: PoolState["status"];
  playerOrder: PlayerId[];
  lockedPlayers: Set<PlayerId>;
  boxGiftIds: Partial<Record<BoxColor, GiftId>>;
  boxContents?: Record<BoxColor, BoxContent>;
  holders: Record<GiftId, Holder>;
  wrappedNumbers: Record<GiftId, number>;
  tokens: Record<PlayerId, number>;
  shieldGiftId?: GiftId;
  round2Counts: Record<GiftId, { taken: number; opportunities: number }>;
  lockState: Record<GiftId, OrdinaryLockState | undefined>;
  pending: PlayerId[];
  lastDecisionAt: Partial<Record<PlayerId, string>>;
  poolSlots: Record<PlayerId, PoolSlot[]>;
  settlement?: SettlementState;
  pauses: PauseInterval[];
  round3StartedAt?: string;
  currentOdds: Record<GiftId, number>;
  successfulSwaps: number;
  giftTakeCounts: Record<GiftId, number>;
  invalidationCommands: Set<string>;
}

interface ReplaySwap {
  target: TargetRef;
  targetGiftId: GiftId;
  handedGiftId: GiftId;
}

const POOL_ONLY_EVENT_TYPES = new Set([
  "POOL_PICK_SET",
  "POOL_PICK_CLEARED",
  "POOL_PICK_UNCHANGED",
  "POOL_PICK_CHANGED",
]);

interface ReplayUndoFrame {
  commandId: string;
  before: EventReplayWork;
  invalidations: EventDraft[];
}

function isUndoableCommand(events: EventDraft[]): boolean {
  const first = events[0];
  if (!first || first.principal.role !== "host") return false;
  switch (first.type) {
    case "GIFT_REVEALED":
    case "TAKE_ATTEMPTED":
    case "DEFENSIVE_DECISION_RESOLVED":
      return true;
    case "OPENING_CALLED":
      return events.some(event => event.type === "GIFT_REVEALED");
    case "ROUND_2_OPPORTUNITIES_CREDITED":
      return events.some(event => event.type === "DECISION_RESOLVED"
        && event.data.round === 2 && ["pass", "swap"].includes(String(event.data.action)));
    case "DECISION_RESOLVED":
      return first.data.round === 3 && ["pass-and-lock", "pass-and-play"].includes(String(first.data.action));
    default:
      return false;
  }
}

function replayFail(message: string, event?: EventDraft, details?: Record<string, unknown>): never {
  throw new RuleError("REPLAY_MISMATCH", message, {
    eventType: event?.type,
    commandId: event?.commandId,
    ...details,
  });
}

function replayAssert(
  condition: unknown,
  message: string,
  event?: EventDraft,
  details?: Record<string, unknown>,
): asserts condition {
  if (!condition) replayFail(message, event, details);
}

function nearlyEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= 1e-9 * Math.max(1, Math.abs(left), Math.abs(right));
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

function projectionFromReplay(work: EventReplayWork): ReplayProjection {
  return {
    phase: work.phase,
    gameVersion: work.gameVersion,
    poolRevision: work.poolRevision,
    holders: structuredClone(work.holders),
    tokens: structuredClone(work.tokens),
    shieldGiftId: work.shieldGiftId,
    round2Counts: structuredClone(work.round2Counts),
    lockState: structuredClone(work.lockState),
    pending: [...work.pending],
    lastDecisionAt: structuredClone(work.lastDecisionAt),
    poolSlots: structuredClone(work.poolSlots),
    settlement: work.settlement ? structuredClone(work.settlement) : undefined,
  };
}

function slotById(work: EventReplayWork, slotId: string): PoolSlot | undefined {
  return Object.values(work.poolSlots).flat().find(slot => slot.id === slotId);
}

function undoReplayAction(
  work: EventReplayWork,
  frame: ReplayUndoFrame | undefined,
  correction: EventDraft,
  restorations: EventDraft[],
): EventReplayWork {
  const data = correction.data;
  replayAssert(
    frame && frame.commandId === data.originalCommandId
      && typeof data.originalEventId === "string" && data.originalEventId.length > 0
      && correction.causationId === data.originalEventId
      && correction.principal.role === "host" && correction.visibility === "public",
    "The undo did not reference the latest undoable host action.",
    correction,
  );
  replayAssert(correction.phase === frame.before.phase, "The undo recorded the wrong restored phase.", correction);
  const expectedSlots = new Map<string, PoolSlot>();
  for (const invalidation of frame.invalidations) {
    const slotId = invalidation.data.slotId as string;
    const current = slotById(work, slotId);
    if (current && !current.targetPlayerId && current.editSequence === invalidation.data.editSequence) {
      expectedSlots.set(slotId, current);
    }
  }
  const poolChange = expectedSlots.size > 0 || work.poolStatus !== frame.before.poolStatus;
  const expectedRevision = work.poolRevision + Number(poolChange);
  replayAssert(
    data.previousPoolRevision === work.poolRevision && data.poolRevision === expectedRevision,
    "The undo did not match the reconstructed pool revision.",
    correction,
  );
  let lastEditSequence = Math.max(0, ...Object.values(work.poolSlots).flat().map(slot => slot.editSequence ?? 0));
  for (const restoration of restorations) {
    const pick = restoration.data;
    const slotId = pick.slotId as string;
    const prior = slotById(frame.before, slotId);
    const current = expectedSlots.get(slotId);
    const editSequence = pick.editSequence;
    replayAssert(
      current && prior?.targetPlayerId && Number.isSafeInteger(editSequence)
        && typeof editSequence === "number" && editSequence > lastEditSequence
        && pick.bettorId === current.bettorId && pick.slotIndex === current.index
        && pick.targetPlayerId === prior.targetPlayerId && pick.placedAt === prior.placedAt
        && pick.prioritySequence === prior.prioritySequence && pick.updatedAt === correction.at
        && restoration.at === correction.at && restoration.visibility === "player-private"
        && restoration.privatePlayerId === current.bettorId,
      "The undo restored a pool pick that did not match the previously invalidated slot.",
      restoration,
    );
    current.targetPlayerId = prior.targetPlayerId;
    current.placedAt = prior.placedAt;
    current.prioritySequence = prior.prioritySequence;
    current.updatedAt = correction.at;
    current.editSequence = editSequence;
    lastEditSequence = editSequence;
    expectedSlots.delete(slotId);
  }
  replayAssert(expectedSlots.size === 0, "The undo omitted an unchanged invalidated pool pick.", correction);
  return {
    ...frame.before,
    gameVersion: work.gameVersion + 1,
    poolRevision: expectedRevision,
    poolSlots: work.poolSlots,
    invalidationCommands: work.invalidationCommands,
  };
}

function applyPoolEvent(work: EventReplayWork, event: EventDraft): boolean {
  const data = event.data;
  if (event.type === "POOL_PICK_UNCHANGED") {
    const slotId = data.slotId as string;
    const slot = slotById(work, slotId);
    replayAssert(slot, "An unchanged pool pick referenced an unknown slot.", event, { slotId });
    replayAssert(slot.targetPlayerId === (data.targetPlayerId as string | undefined), "An unchanged pool pick did not match the reconstructed slot.", event);
    return true;
  }
  if (event.type === "POOL_PICK_SET" || event.type === "POOL_PICK_CLEARED") {
    const slotId = data.slotId as string;
    const slot = slotById(work, slotId);
    replayAssert(slot, "A pool edit referenced an unknown slot.", event, { slotId });
    const target = data.targetPlayerId as PlayerId | undefined;
    if (target) {
      slot.targetPlayerId = target;
      slot.placedAt = data.placedAt as string;
      slot.prioritySequence = data.prioritySequence as number;
    } else {
      delete slot.targetPlayerId;
      delete slot.placedAt;
      delete slot.prioritySequence;
    }
    slot.updatedAt = event.at;
    slot.editSequence = data.editSequence as number;
    work.poolRevision = data.poolRevision as number;
    return true;
  }
  if (event.type === "POOL_PICK_CHANGED") {
    const bettorId = data.bettorId as PlayerId;
    const index = data.slotIndex as number;
    const slot = work.poolSlots[bettorId]?.find(candidate => candidate.index === index);
    replayAssert(slot, "A persisted pool edit referenced an unknown slot index.", event, { bettorId, index });
    const target = data.targetPlayerId as PlayerId | null;
    if (target) {
      slot.targetPlayerId = target;
      slot.placedAt = data.placedAt as string;
      slot.prioritySequence = data.prioritySequence as number;
    } else {
      delete slot.targetPlayerId;
      delete slot.placedAt;
      delete slot.prioritySequence;
    }
    slot.updatedAt = event.at;
    slot.editSequence = data.prioritySequence as number | undefined;
    work.poolRevision += 1;
    return true;
  }
  if (event.type === "POOL_PICK_INVALIDATED") {
    const slotId = data.slotId as string;
    const slot = slotById(work, slotId);
    replayAssert(slot, "A pool invalidation referenced an unknown slot.", event, { slotId });
    replayAssert(slot.targetPlayerId === data.targetPlayerId, "A pool invalidation did not match the reconstructed target.", event);
    delete slot.targetPlayerId;
    delete slot.placedAt;
    delete slot.prioritySequence;
    slot.updatedAt = event.at;
    slot.editSequence = data.editSequence as number;
    const invalidation = data.reason === "target-locked"
      ? `${event.commandId}:${String(data.targetPlayerId)}`
      : `${event.commandId}:player-removed`;
    if (!work.invalidationCommands.has(invalidation)) {
      work.invalidationCommands.add(invalidation);
      work.poolRevision += 1;
    }
    if (data.poolRevision !== undefined) {
      replayAssert(data.poolRevision === work.poolRevision, "A pool invalidation did not match the reconstructed revision.", event);
    }
    return true;
  }
  return false;
}

function applyReplayEvent(
  work: EventReplayWork,
  event: EventDraft,
  commandWillClose: boolean,
  completedSwap: ReplaySwap | undefined,
): void {
  if (applyPoolEvent(work, event)) return;
  const data = event.data;
  switch (event.type) {
    case "GAME_CREATED":
      replayAssert(!work.created, "The ledger created the game more than once.", event);
      work.created = true;
      work.phase = "lobby";
      return;
    case "MYSTERY_BOXES_CREATED":
    case "BOX_ASSIGNMENT_CREATED": {
      const ids = data.giftIds as Partial<Record<BoxColor, GiftId>> | undefined;
      const affected = event.affectedGiftIds ?? [];
      const red = ids?.red ?? affected[0];
      const blue = ids?.blue ?? affected[1];
      replayAssert(red && blue && red !== blue, "The secret box event did not identify both gifts.", event);
      replayAssert(!work.boxGiftIds.red && !work.boxGiftIds.blue, "The Mystery Box inventory was created more than once.", event);
      const initialHostSlots = data.initialHostSlots as Partial<Record<HostSlotId, GiftId>> | undefined;
      if (initialHostSlots) {
        replayAssert(
          initialHostSlots["host-a"] === red && initialHostSlots["host-b"] === blue,
          "The initial Mystery Box host slots did not match their gift IDs.",
          event,
        );
      }
      work.boxGiftIds = { red, blue };
      work.holders[red] = { kind: "host", slotId: "host-a" };
      work.holders[blue] = { kind: "host", slotId: "host-b" };
      if (event.type === "BOX_ASSIGNMENT_CREATED") {
        const redContent = data.red as BoxContent | undefined;
        const blueContent = data.blue as BoxContent | undefined;
        if (redContent !== undefined || blueContent !== undefined) {
          replayAssert(
            (redContent === "zonk" && blueContent === "good")
              || (redContent === "good" && blueContent === "zonk"),
            "The legacy Mystery Box assignment did not contain one good prize and one zonk.",
            event,
          );
          work.boxContents = { red: redContent, blue: blueContent } as Record<BoxColor, BoxContent>;
        }
      }
      return;
    }
    case "BOX_ASSIGNMENT_SET": {
      replayAssert(work.boxGiftIds.red && work.boxGiftIds.blue, "A Mystery Box assignment occurred before the box inventory was created.", event);
      const zonkColor = data.zonkColor as BoxColor;
      replayAssert(zonkColor === "red" || zonkColor === "blue", "A Mystery Box assignment used an invalid color.", event);
      const previousZonkColor = work.boxContents
        ? work.boxContents.red === "zonk" ? "red" : "blue"
        : undefined;
      replayAssert(data.previousZonkColor === previousZonkColor, "A Mystery Box correction did not match the prior assignment.", event);
      work.boxContents = zonkColor === "red"
        ? { red: "zonk", blue: "good" }
        : { red: "good", blue: "zonk" };
      return;
    }
    case "PLAYER_JOINED": {
      const playerId = data.playerId as PlayerId;
      replayAssert(playerId && !work.playerOrder.includes(playerId), "A player join was missing or duplicated its stable ID.", event);
      work.playerOrder.push(playerId);
      work.tokens[playerId] = 0;
      return;
    }
    case "PLAYER_RENAMED": {
      const playerId = data.playerId as PlayerId;
      replayAssert(work.playerOrder.includes(playerId), "A player name correction targeted an unknown seat.", event, { playerId });
      return;
    }
    case "PLAYER_REMOVED": {
      const playerId = data.playerId as PlayerId;
      replayAssert(work.playerOrder.includes(playerId) && work.phase !== "reveal" && work.phase !== "finished", "A player removal was outside active play or referenced an absent seat.", event, { playerId });
      const giftId = Object.entries(work.holders).find(([, holder]) => holder.kind === "player" && holder.playerId === playerId)?.[0];
      replayAssert(giftId === data.giftId, "The removed seat did not hold the gift moved to the host.", event, { playerId, giftId });
      const retiredGiftId = data.retiredWrappedGiftId as GiftId | undefined;
      if (giftId) {
        const slotId = data.hostSlotId as HostSlotId;
        replayAssert(typeof slotId === "string" && slotId.startsWith("host-removed-") && !retiredGiftId
          && !Object.values(work.holders).some(holder => holder.kind === "host" && holder.slotId === slotId), "The removed gift did not receive a new trade-only host slot.", event, { giftId, slotId });
        work.holders[giftId] = { kind: "host", slotId };
        const lock = work.lockState[giftId];
        if (lock?.locked) {
          const baseAfter = Math.min(lock.base, 100);
          replayAssert(sameValue(data.releasedLock, { cause: lock.cause, lockedAt: lock.lockedAt, baseBefore: lock.base, baseAfter }), "A host return did not reconcile against the prior lock.", event, { giftId });
          lock.base = baseAfter;
          lock.locked = false;
          delete lock.lockedAt;
          delete lock.cause;
        } else {
          replayAssert(data.releasedLock === undefined, "A host return released a nonexistent lock.", event, { giftId });
        }
        delete work.currentOdds[giftId];
      } else if (work.phase === "opening") {
        const lastWrappedNumber = Math.max(...Object.keys(work.holders)
          .filter(id => work.holders[id]?.kind === "wrapped")
          .map(id => work.wrappedNumbers[id]!));
        replayAssert(retiredGiftId && work.holders[retiredGiftId]?.kind === "wrapped"
          && work.wrappedNumbers[retiredGiftId] === lastWrappedNumber
          && data.retiredWrappedNumber === lastWrappedNumber && data.hostSlotId === undefined, "An unopened player removal did not set aside the last numbered wrapped gift.", event, { retiredGiftId });
        delete work.holders[retiredGiftId];
        delete work.wrappedNumbers[retiredGiftId];
        delete work.round2Counts[retiredGiftId];
        delete work.lockState[retiredGiftId];
      } else {
        replayAssert(work.phase === "lobby" && !retiredGiftId && data.hostSlotId === undefined, "A seat was removed after opening without its gift.", event, { playerId });
      }
      work.playerOrder = work.playerOrder.filter(id => id !== playerId);
      work.pending = work.pending.filter(id => id !== playerId);
      work.lockedPlayers.delete(playerId);
      delete work.tokens[playerId];
      return;
    }
    case "GIFT_RENAMED": {
      const giftId = data.giftId as GiftId;
      replayAssert(work.round2Counts[giftId] && work.holders[giftId]?.kind !== "wrapped", "A gift name correction targeted a gift that had not been opened.", event, { giftId });
      return;
    }
    case "WRAPPED_GIFTS_CREATED": {
      const gifts = data.gifts as Array<{ giftId: GiftId; wrappedNumber: number }>;
      replayAssert(Array.isArray(gifts), "The wrapped-gift creation event is malformed.", event);
      for (const item of gifts) {
        replayAssert(!work.holders[item.giftId], "A wrapped gift ID was reused.", event, { giftId: item.giftId });
        work.holders[item.giftId] = { kind: "wrapped" };
        work.wrappedNumbers[item.giftId] = item.wrappedNumber;
        work.round2Counts[item.giftId] = { taken: 0, opportunities: 0 };
        work.lockState[item.giftId] = undefined;
      }
      return;
    }
    case "GIFT_REVEALED": {
      const giftId = data.giftId as GiftId;
      const playerId = data.openerId as PlayerId;
      replayAssert(work.holders[giftId]?.kind === "wrapped", "A reveal did not start from a wrapped gift.", event, { giftId });
      replayAssert(!Object.values(work.holders).some(holder => holder.kind === "player" && holder.playerId === playerId), "An opener already held a gift.", event, { playerId });
      work.holders[giftId] = { kind: "player", playerId };
      return;
    }
    case "PHASE_CHANGED": {
      const from = data.from as Phase;
      const to = data.to as Phase;
      replayAssert(work.phase === from, "A phase transition did not match the reconstructed phase.", event, { expected: work.phase, from, to });
      work.phase = to;
      return;
    }
    case "ROUND_2_TOKENS_INITIALIZED": {
      const balances = data.balances as Record<PlayerId, number>;
      for (const playerId of work.playerOrder) work.tokens[playerId] = balances[playerId] ?? 0;
      return;
    }
    case "TOKEN_CREDITED": {
      const playerId = data.playerId as PlayerId;
      const before = data.before as number;
      const after = data.after as number;
      replayAssert(work.tokens[playerId] === before && after === before + 1, "A scheduled token credit did not reconcile.", event, { playerId, before, after, reconstructed: work.tokens[playerId] });
      work.tokens[playerId] = after;
      return;
    }
    case "ROUND_2_OPPORTUNITIES_CREDITED": {
      const deltas = data.deltas as Record<GiftId, { before: number; after: number }>;
      for (const [giftId, delta] of Object.entries(deltas)) {
        const counts = work.round2Counts[giftId];
        replayAssert(counts && counts.opportunities === delta.before && delta.after === delta.before + 1, "A Round 2 opportunity delta did not reconcile.", event, { giftId });
        counts.opportunities = delta.after;
      }
      return;
    }
    case "ROUND_2_SWAP_COMPLETED": {
      const actorId = data.actorId as PlayerId;
      const defenderId = data.displacedPlayerId as PlayerId;
      const targetGiftId = data.targetGiftId as GiftId;
      const handedGiftId = data.handedGiftId as GiftId;
      const tokenBefore = data.tokenBefore as number;
      const tokenAfter = data.tokenAfter as number;
      replayAssert(work.holders[targetGiftId]?.kind === "player" && work.holders[targetGiftId]?.playerId === defenderId, "A Round 2 target was not held by its recorded defender.", event);
      replayAssert(work.holders[handedGiftId]?.kind === "player" && work.holders[handedGiftId]?.playerId === actorId, "A Round 2 handed-away gift was not held by the actor.", event);
      replayAssert(work.tokens[actorId] === tokenBefore && tokenAfter === tokenBefore - 1, "A Round 2 token debit did not reconcile.", event);
      const counts = work.round2Counts[targetGiftId];
      replayAssert(counts && counts.taken === data.takenBefore && data.takenAfter === (data.takenBefore as number) + 1, "A Round 2 take count did not reconcile.", event);
      work.tokens[actorId] = tokenAfter;
      counts.taken = data.takenAfter as number;
      work.holders[targetGiftId] = { kind: "player", playerId: actorId };
      work.holders[handedGiftId] = { kind: "player", playerId: defenderId };
      return;
    }
    case "SHIELD_MOVED":
      replayAssert(work.shieldGiftId === (data.fromGiftId as GiftId | undefined), "The shield's prior gift did not reconcile.", event);
      work.shieldGiftId = data.toGiftId as GiftId;
      return;
    case "SHIELD_CLEARED":
      replayAssert(work.shieldGiftId === data.giftId, "The cleared shield did not match the reconstructed shield.", event);
      delete work.shieldGiftId;
      return;
    case "ROUND_2_RECONCILED": {
      const counts = data.counts as EventReplayWork["round2Counts"];
      replayAssert(sameValue(work.round2Counts, counts), "Round 2 counters did not reconcile against their transaction deltas.", event);
      const parameters = data.parameters as Record<GiftId, Omit<OrdinaryLockState, "locked">>;
      const initialization = data.lockInitialization;
      replayAssert(initialization === undefined || initialization === UNTAKEN_BONUS_LOCK_INITIALIZATION
        || initialization === LOWEST_UNTAKEN_BONUS_LOCK_INITIALIZATION,
        "Round 3 recorded an unknown lock initialization.", event);
      const expected = calculateLockParameters(work.playerOrder.length, work.round2Counts, initialization ?? "legacy");
      replayAssert(sameValue(parameters, expected), "Round 3 parameters did not reproduce from the Round 2 counters.", event);
      for (const [giftId, parameter] of Object.entries(expected)) {
        work.lockState[giftId] = { ...structuredClone(parameter), locked: false };
      }
      return;
    }
    case "POOL_OPENED":
      work.poolRevision = data.poolRevision as number;
      work.poolStatus = "open";
      return;
    case "POOL_SLOTS_CREATED":
      work.poolSlots = structuredClone(data.slotsByPlayer as Record<PlayerId, PoolSlot[]>);
      return;
    case "ROUND_3_STARTED":
      work.round3StartedAt = event.at;
      work.pending = [...(data.activePlayerIds as PlayerId[])];
      return;
    case "INITIATIVE_DRAWN": {
      replayAssert(work.round3StartedAt, "An initiative draw occurred before Round 3 started.", event);
      const eligible = data.eligible as Array<{ playerId: PlayerId; lastQualifyingAt: string; activeWaitMilliseconds: number; weight: number }>;
      replayAssert(sameValue(eligible.map(item => item.playerId), work.pending), "The initiative candidates did not match the reconstructed pending set.", event, { pending: work.pending });
      for (const item of eligible) {
        const from = work.lastDecisionAt[item.playerId] ?? work.round3StartedAt;
        const wait = pauseAdjustedMilliseconds(from, event.at, work.pauses);
        const weight = initiativeWeight(from, event.at, work.pauses);
        replayAssert(item.lastQualifyingAt === from && item.activeWaitMilliseconds === wait && nearlyEqual(item.weight, weight), "A logged initiative wait or weight could not be reproduced.", event, { playerId: item.playerId });
      }
      const selected = data.selectedPlayerId as PlayerId;
      const sampleValue = data.sample as number;
      replayAssert(sampleValue >= 0 && sampleValue < 1, "An initiative draw sample was outside [0, 1).", event);
      const recomputed = chooseWeighted(eligible.map(item => ({ value: item.playerId, weight: item.weight })), sampleValue);
      replayAssert(recomputed === selected && work.pending.includes(selected), "The logged initiative draw result could not be reproduced.", event, { selected, recomputed });
      work.pending = work.pending.filter(id => id !== selected);
      work.currentOdds = Object.fromEntries(Object.entries(work.lockState)
        .filter((entry): entry is [GiftId, OrdinaryLockState] => Boolean(entry[1] && !entry[1].locked))
        .map(([giftId, lock]) => [giftId, lock.base]));
      work.successfulSwaps = 0;
      work.giftTakeCounts = {};
      return;
    }
    case "SWAP_COMPLETED": {
      const attackerId = data.attackerId as PlayerId;
      const defenderId = data.displacedPlayerId as PlayerId | undefined;
      const target = data.target as TargetRef;
      const targetGiftId = data.targetGiftId as GiftId;
      const handedGiftId = data.handedGiftId as GiftId;
      replayAssert(work.holders[handedGiftId]?.kind === "player" && work.holders[handedGiftId]?.playerId === attackerId, "A Round 3 handed-away gift was not held by the attacker.", event);
      if (target.kind === "player") {
        replayAssert(defenderId === target.playerId && work.holders[targetGiftId]?.kind === "player" && work.holders[targetGiftId]?.playerId === target.playerId, "A Round 3 player target did not match its recorded holder.", event);
        work.holders[handedGiftId] = { kind: "player", playerId: target.playerId };
      } else {
        replayAssert(work.holders[targetGiftId]?.kind === "host" && work.holders[targetGiftId]?.slotId === target.slotId, "A host target did not match its recorded slot.", event);
        work.holders[handedGiftId] = { kind: "host", slotId: target.slotId };
      }
      work.holders[targetGiftId] = { kind: "player", playerId: attackerId };
      work.lastDecisionAt[attackerId] = event.at;
      work.successfulSwaps += 1;
      replayAssert(data.successfulSwapCount === work.successfulSwaps, "The successful-swap chain count did not reconcile.", event);
      return;
    }
    case "DEFENSIVE_DECISION_RESOLVED": {
      const attackerId = data.attackerId as PlayerId;
      const defenderId = data.defenderId as PlayerId;
      work.lastDecisionAt[attackerId] = event.at;
      work.lastDecisionAt[defenderId] = event.at;
      return;
    }
    case "DECISION_RESOLVED":
      if (data.round === 3) work.lastDecisionAt[data.actorId as PlayerId] = event.at;
      return;
    case "LOCK_ODDS_CHANGED": {
      const giftId = data.giftId as GiftId;
      const lock = work.lockState[giftId];
      replayAssert(lock, "An odds change referenced an ordinary gift without parameters.", event, { giftId });
      const trigger = data.trigger as string;
      const holder = work.holders[giftId];
      const heldByActivePlayer = holder?.kind === "player" && work.playerOrder.includes(holder.playerId)
        && !work.lockedPlayers.has(holder.playerId);
      if (trigger === "successful-player-take" || trigger === "successful-host-take") {
        const targetKind = trigger === "successful-host-take" ? "host" : "player";
        replayAssert(completedSwap?.target.kind === targetKind && completedSwap.targetGiftId === giftId
          && heldByActivePlayer && !lock.locked, "A take odds increase did not match the gift acquired in that swap.", event, { giftId });
        const before = data.before as number;
        const after = data.after as number;
        replayAssert(nearlyEqual(work.currentOdds[giftId] ?? lock.base, before) && nearlyEqual(after, before + (data.increase as number)), "A take odds increase did not reconcile.", event, { giftId });
        replayAssert(data.successfulSwapCount === work.successfulSwaps, "A take odds event used the wrong chain count.", event, { giftId });
        const expectedTakeCount = (work.giftTakeCounts[giftId] ?? 0) + 1;
        replayAssert(data.giftTakeCount === expectedTakeCount, "A take odds event used the wrong per-gift count.", event, { giftId });
        const sample = data.sample as number;
        replayAssert(sample >= 0 && sample < 1 && nearlyEqual(data.increase as number, takeIncrease(sample, lock.factor, expectedTakeCount, work.successfulSwaps)), "A take increase did not match its random sample and lock formula.", event, { giftId });
        work.giftTakeCounts[giftId] = expectedTakeCount;
        work.currentOdds[giftId] = after;
      } else if (trigger === "turn-carryover") {
        replayAssert(nearlyEqual(lock.base, data.baseBefore as number) && nearlyEqual(work.currentOdds[giftId] ?? lock.base, data.currentBefore as number), "A turn cooldown did not start from the reconstructed base/current odds.", event, { giftId });
        replayAssert(nearlyEqual(data.baseAfter as number, turnCarryover(lock.base, data.currentBefore as number, lock.s, lock.w)), "A turn cooldown did not match the lock formula.", event, { giftId });
        lock.base = data.baseAfter as number;
      } else if (trigger === "host-trade-carryover") {
        const current = work.currentOdds[giftId];
        const returnedToHost = completedSwap?.target.kind === "host" && completedSwap.handedGiftId === giftId
          && holder?.kind === "host" && holder.slotId === completedSwap.target.slotId;
        replayAssert(completedSwap?.target.kind === "host" && !lock.locked && (heldByActivePlayer || returnedToHost)
          && (work.giftTakeCounts[giftId] ?? 0) > 0 && current !== undefined,
        "Full carryover applies only to an unlocked gift taken during a turn that ends with a host trade.", event, { giftId });
        replayAssert(nearlyEqual(lock.base, data.baseBefore as number) && nearlyEqual(current, data.currentBefore as number)
          && nearlyEqual(current, data.baseAfter as number), "Host-trade carryover did not preserve the current lock odds.", event, { giftId });
        lock.base = current;
      } else if (trigger === "cycle-increase") {
        replayAssert(!lock.locked && (heldByActivePlayer || holder?.kind === "host"),
          "A cycle increase did not match an unlocked gift held by a trading player or the host.", event, { giftId });
        replayAssert(nearlyEqual(lock.base, data.before as number) && nearlyEqual(data.after as number, (data.before as number) + (data.increase as number)), "A cycle increase did not reconcile.", event, { giftId });
        const sample = data.sample as number;
        replayAssert(sample >= 0 && sample < 1 && nearlyEqual(data.increase as number, cycleIncrease(sample, lock.factor, data.cycle as number)), "A cycle increase did not match its random sample and lock formula.", event, { giftId });
        lock.base = data.after as number;
      }
      return;
    }
    case "GIFT_LOCKED": {
      const playerId = data.playerId as PlayerId;
      const giftId = data.giftId as GiftId;
      const lock = work.lockState[giftId];
      replayAssert(lock && work.holders[giftId]?.kind === "player" && work.holders[giftId]?.playerId === playerId, "A lock did not match the gift's reconstructed holder.", event, { playerId, giftId });
      if (data.cause === "take" || data.cause === "cycle") {
        const odds = data.cause === "take" ? work.currentOdds[giftId] : lock.base;
        replayAssert(odds !== undefined && odds >= 100, "A mandatory lock occurred below 100% lock odds.", event, { giftId });
      }
      if (data.cause === "last-gift") {
        const remainingOrdinary = Object.entries(work.lockState).filter(([id, state]) => {
          const holder = work.holders[id];
          return state && !state.locked && holder?.kind === "player"
            && work.playerOrder.includes(holder.playerId) && !work.lockedPlayers.has(holder.playerId);
        });
        replayAssert(work.phase === "round3" && work.poolStatus === "open" && commandWillClose
          && remainingOrdinary.length === 1 && remainingOrdinary[0]?.[0] === giftId,
          "The final automatic lock did not match the only unlocked ordinary gift held by a player.", event, { giftId });
      }
      lock.locked = true;
      lock.lockedAt = event.at;
      lock.cause = data.cause as OrdinaryLockState["cause"];
      work.lockedPlayers.add(playerId);
      work.pending = work.pending.filter(id => id !== playerId);
      return;
    }
    case "ROUND_3_TURN_ENDED":
      work.currentOdds = {};
      work.successfulSwaps = 0;
      work.giftTakeCounts = {};
      return;
    case "CYCLE_COMPLETED":
      if (!commandWillClose) work.pending = work.playerOrder.filter(id => !work.lockedPlayers.has(id));
      return;
    case "GAME_PAUSED":
      work.pauses.push({ startedAt: data.startedAt as string });
      return;
    case "GAME_RESUMED": {
      const pause = work.pauses[work.pauses.length - 1];
      replayAssert(pause && !pause.endedAt && pause.startedAt === data.startedAt, "A resume did not match the open pause interval.", event);
      pause.endedAt = data.endedAt as string;
      return;
    }
    case "POOL_CLOSED":
      work.poolRevision = data.poolRevision as number;
      work.poolStatus = "frozen";
      return;
    case "EXCHANGE_CLOSED":
      work.settlement = { revealed: false };
      return;
    case "BOXES_REVEALED": {
      const contents = data.contents as Record<BoxColor, "good" | "zonk">;
      replayAssert(work.boxContents, "The boxes were revealed without a recorded Mystery Box setup.", event);
      replayAssert(sameValue(contents, work.boxContents), "The revealed Mystery Box contents did not match the recorded setup.", event);
      const holders = data.holders as Record<BoxColor, Holder>;
      const zonkColor: BoxColor = contents.red === "zonk" ? "red" : "blue";
      work.settlement = { revealed: true, revealedAt: event.at, zonkColor, zonkHolder: structuredClone(holders[zonkColor]) };
      return;
    }
    case "POOL_SETTLED": {
      replayAssert(work.settlement?.revealed && work.settlement.zonkHolder, "The pool settled before the boxes were reconstructed.", event);
      const zonkHolder = work.settlement.zonkHolder;
      const correct = zonkHolder.kind === "player"
        ? Object.values(work.poolSlots).flat()
          .filter(slot => slot.targetPlayerId === zonkHolder.playerId && slot.prioritySequence !== undefined)
          .sort((left, right) => left.prioritySequence! - right.prioritySequence!)
        : [];
      const winner = correct[0];
      const noWinnerReason = zonkHolder.kind === "host" ? "host-held-zonk" : winner ? undefined : "no-correct-pick";
      replayAssert(data.poolWinnerId === winner?.bettorId && data.noWinnerReason === noWinnerReason, "The pool settlement did not match uninterrupted priority.", event);
      work.settlement.poolWinnerId = winner?.bettorId;
      work.settlement.winningSlotId = winner?.id;
      work.settlement.noWinnerReason = noWinnerReason;
      return;
    }
    case "PRIZE_DISPOSITION_RECORDED":
      replayAssert(work.settlement?.revealed, "Prize disposition preceded the public reveal.", event);
      if (data.kind === "direct-winner-choice") {
        replayAssert(data.slotId === "host-a" || data.slotId === "host-b", "The prize came from a trade-only host slot.", event);
        work.settlement.chosenHostSlotId = data.slotId;
        work.settlement.prizeGiftId = data.giftId as GiftId;
      } else {
        work.settlement.fallbackDisposition = data.disposition as string;
      }
      return;
    case "DEFENSE_ROLLED": {
      const giftId = data.giftId as GiftId;
      const lock = work.lockState[giftId];
      replayAssert(lock, "A defensive roll must target an ordinary gift.", event, { giftId });
      const odds = (work.currentOdds[giftId] ?? lock.base) / 100;
      const roll = data.roll as number;
      replayAssert(roll >= 0 && roll < 1 && nearlyEqual(odds, data.probability as number) && data.hit === (roll < odds), "A defensive offer did not match its recorded roll and lock odds.", event, { giftId });
      return;
    }
    case "STATE_COMMITTED":
    case "ROSTER_FROZEN":
    case "OPENING_ORDER_DRAWN":
    case "OPENING_CALLED":
    case "OPENING_CONFIRMED":
    case "DECISION_OFFERED":
    case "DECISION_CANCELED":
    case "ROUND_2_TURN_STARTED":
    case "ROUND_2_TURN_ENDED":
    case "ROUND_2_COMPLETED":
    case "ROUND_2_ORDER_DRAWN":
    case "ROUND_3_TURN_ENDED_RECORDED":
    case "TAKE_ATTEMPTED":
    case "DEFENSIVE_DECISION_OFFERED":
    case "POOL_TARGET_INVALIDATED":
    case "GAME_FINISHED":
    case "CORRECTION_ANNOTATED":
      return;
    default:
      return;
  }
}

/**
 * Reconstructs the replay projection from causal domain events. STATE_COMMITTED
 * records are used only as integrity witnesses; their embedded state is never
 * used as the source of the returned result.
 */
export interface ReplayWithSecrets {
  projection: ReplayProjection;
  secretProjection: SecretReplayProjection;
}

export function replayEventsWithSecrets(events: EventDraft[]): ReplayWithSecrets {
  if (events.length === 0) throw new RuleError("REPLAY_EMPTY", "The event stream is empty.");
  const groups: EventDraft[][] = [];
  const seenCommandIds = new Set<string>();
  for (const event of events) {
    const current = groups[groups.length - 1];
    if (!current || current[0]!.commandId !== event.commandId) {
      replayAssert(!seenCommandIds.has(event.commandId), "Events for one command were not contiguous.", event);
      seenCommandIds.add(event.commandId);
      groups.push([event]);
    } else {
      current.push(event);
    }
  }

  let work: EventReplayWork = {
    created: false,
    phase: "lobby",
    gameVersion: 0,
    poolRevision: 0,
    poolStatus: "closed",
    playerOrder: [],
    lockedPlayers: new Set(),
    boxGiftIds: {},
    holders: {},
    wrappedNumbers: {},
    tokens: {},
    round2Counts: {},
    lockState: {},
    pending: [],
    lastDecisionAt: {},
    poolSlots: {},
    pauses: [],
    currentOdds: {},
    successfulSwaps: 0,
    giftTakeCounts: {},
    invalidationCommands: new Set(),
  };

  let checkpointCount = 0;
  let undoFrame: ReplayUndoFrame | undefined;
  for (const group of groups) {
    const domainEvents = group.filter(event => event.type !== "STATE_COMMITTED");
    const hasCheckpoint = group.some(event => event.type === "STATE_COMMITTED");
    const poolOnly = domainEvents.length > 0 && domainEvents.every(event => POOL_ONLY_EVENT_TYPES.has(event.type));
    const correction = domainEvents.find(event => event.type === "HOST_ACTION_UNDONE");
    if (correction) {
      const restorations = domainEvents.slice(1);
      replayAssert(
        hasCheckpoint && domainEvents[0] === correction && group.at(-1)?.type === "STATE_COMMITTED"
          && restorations.every(event => event.type === "POOL_PICK_RESTORED"),
        "The undo transaction did not contain the expected correction and checkpoint.",
        correction,
      );
      work = undoReplayAction(work, undoFrame, correction, restorations);
      undoFrame = undefined;
    } else {
      const orphanRestore = domainEvents.find(event => event.type === "POOL_PICK_RESTORED");
      replayAssert(!orphanRestore, "A pool pick restoration had no host undo.", orphanRestore);
      if (hasCheckpoint && !poolOnly) {
        undoFrame = isUndoableCommand(domainEvents) ? {
          commandId: domainEvents[0]!.commandId,
          before: structuredClone(work),
          invalidations: domainEvents.filter(event => event.type === "POOL_PICK_INVALIDATED"),
        } : undefined;
        work.gameVersion += 1;
      }
    }
    const closing = group.find(event => event.type === "EXCHANGE_CLOSED");
    const finalGiftLock = group.find(event => event.type === "GIFT_LOCKED" && event.data.cause === "last-gift");
    if (finalGiftLock || closing?.data.reason === LAST_ORDINARY_GIFT_LOCKED_REASON) {
      replayAssert(finalGiftLock && closing?.data.reason === LAST_ORDINARY_GIFT_LOCKED_REASON,
        "The final automatic lock and the exchange closure reason did not reconcile.", finalGiftLock ?? closing);
    }
    const willClose = Boolean(closing);
    let completedSwap: ReplaySwap | undefined;
    for (const event of group) {
      if (event.type === "STATE_COMMITTED") {
        checkpointCount += 1;
        const expected = event.data.replay as ReplayProjection | undefined;
        replayAssert(expected && sameValue(projectionFromReplay(work), expected), "A committed checkpoint did not match event-derived replay state.", event, {
          reconstructed: projectionFromReplay(work),
          checkpoint: expected,
        });
      } else if (!correction) {
        applyReplayEvent(work, event, willClose, completedSwap);
        if (event.type === "SWAP_COMPLETED") {
          completedSwap = {
            target: event.data.target as TargetRef,
            targetGiftId: event.data.targetGiftId as GiftId,
            handedGiftId: event.data.handedGiftId as GiftId,
          };
        }
      }
    }
  }
  replayAssert(work.created, "The event stream has no GAME_CREATED event.");
  replayAssert(checkpointCount > 0, "The event stream has no integrity checkpoints.");
  return {
    projection: projectionFromReplay(work),
    secretProjection: {
      boxContents: work.boxContents ? structuredClone(work.boxContents) : undefined,
    },
  };
}

export function replayEvents(events: EventDraft[]): ReplayProjection {
  return replayEventsWithSecrets(events).projection;
}

export function assertGameInvariants(state: GameState): void {
  const giftIds = Object.keys(state.gifts).sort();
  invariant(
    giftIds.length === Object.keys(state.holderByGift).length
      && giftIds.every(id => state.holderByGift[id] !== undefined),
    "INVARIANT_GIFT_HOLDERS",
    "Every gift must have exactly one canonical holder entry.",
  );

  const hostA = giftInHostSlot(state, "host-a");
  const hostB = giftInHostSlot(state, "host-b");
  invariant(hostA !== undefined && hostB !== undefined && hostA !== hostB, "INVARIANT_HOST_SLOTS", "Both host slots must contain one gift.");

  if (state.boxContents) {
    invariant(
      (state.boxContents.red === "zonk" && state.boxContents.blue === "good")
        || (state.boxContents.red === "good" && state.boxContents.blue === "zonk"),
      "INVARIANT_BOX_ASSIGNMENT",
      "Exactly one Mystery Box must contain the zonk.",
    );
  }
  if (state.phase !== "lobby") {
    invariant(state.boxContents, "INVARIANT_BOX_ASSIGNMENT", "Mystery Boxes must be assigned before the roster freezes.");
  }

  const playerGiftCounts = new Map<PlayerId, number>();
  const hostSlots = new Set<HostSlotId>();
  for (const holder of Object.values(state.holderByGift)) {
    if (holder.kind === "player") {
      invariant(state.players[holder.playerId] && !state.players[holder.playerId]!.removedAt, "INVARIANT_REMOVED_HOLDING", "Only active seats can hold gifts.");
      playerGiftCounts.set(holder.playerId, (playerGiftCounts.get(holder.playerId) ?? 0) + 1);
    } else if (holder.kind === "host") {
      invariant(!hostSlots.has(holder.slotId), "INVARIANT_HOST_SLOTS", "A host slot cannot hold multiple gifts.");
      hostSlots.add(holder.slotId);
    }
  }
  for (const playerId of state.playerOrder) {
    const count = playerGiftCounts.get(playerId) ?? 0;
    if (["round2", "round3", "reveal", "finished"].includes(state.phase)) {
      invariant(count === 1, "INVARIANT_PLAYER_GIFT", "Every player must hold exactly one gift after opening.");
    } else {
      invariant(count <= 1, "INVARIANT_PLAYER_GIFT", "A player cannot hold more than one gift.");
    }
    const player = state.players[playerId]!;
    invariant(!player.removedAt, "INVARIANT_REMOVED_SEAT", "Removed seats cannot be in the active roster.");
    invariant(player.tokens >= 0, "INVARIANT_TOKENS", "Tokens cannot be negative.");
    if (player.status === "locked") {
      const held = giftOfPlayer(state, playerId);
      invariant(held === player.lockedGiftId, "INVARIANT_LOCK_HOLDING", "A locked player must retain the locked gift.");
      const gift = held ? state.gifts[held] : undefined;
      invariant(gift?.kind === "ordinary" && gift.lock?.locked, "INVARIANT_BOX_LOCK", "Mystery Boxes cannot lock.");
      invariant(!state.round3?.pending.includes(playerId), "INVARIANT_LOCK_PENDING", "Locked players cannot remain pending.");
    }
  }

  for (const gift of Object.values(state.gifts)) {
    invariant(gift.kind !== "box" || !("lock" in gift), "INVARIANT_BOX_LOCK_DATA", "Mystery Boxes bypass lock math.");
  }

  if (state.round2?.turn) {
    invariant(
      state.round2.turn.decision.actorId === state.round2.turn.actorId,
      "INVARIANT_ROUND2_ACTOR",
      "Round 2 decision-maker and turn actor must match.",
    );
    invariant(
      state.round2.order[state.round2.cursor] === state.round2.turn.scheduledPlayerId,
      "INVARIANT_ROUND2_SCHEDULE",
      "The Round 2 scheduled player must remain at the public cursor for the whole chain.",
    );
  }

  if (state.phase === "round2" && state.round2?.completedAt) {
    invariant(
      state.round2.cursor >= state.round2.order.length && !state.round2.turn,
      "INVARIANT_ROUND2_COMPLETION",
      "A completed Round 2 cannot have another scheduled turn.",
    );
    invariant(!state.round3 && state.pool.status === "closed", "INVARIANT_ROUND2_GATE", "Round 3 state and pool betting begin only after the host starts Round 3.");
  }

  if (state.round3?.turn) {
    const turn = state.round3.turn;
    invariant(turn.decision !== undefined || turn.pendingDefense !== undefined, "INVARIANT_ROUND3_PROMPT", "A Round 3 turn must have one outstanding prompt.");
    invariant(!(turn.decision && turn.pendingDefense), "INVARIANT_ROUND3_DOUBLE_PROMPT", "A turn cannot have a normal decision and a defense simultaneously.");
    if (turn.decision) invariant(turn.decision.actorId === turn.actorId, "INVARIANT_ROUND3_ACTOR", "Round 3 actor and decision-maker must match.");
  }

  for (const [bettorId, slots] of Object.entries(state.pool.slotsByPlayer)) {
    const occupied = slots.map(slot => slot.targetPlayerId).filter((id): id is string => Boolean(id));
    invariant(!occupied.length || !state.players[bettorId]?.removedAt, "INVARIANT_REMOVED_BALLOT", "A removed bettor cannot retain a live pick.");
    invariant(new Set(occupied).size === occupied.length, "INVARIANT_POOL_UNIQUE", "A bettor cannot name the same target twice.");
    for (const target of occupied) {
      invariant(target !== bettorId, "INVARIANT_POOL_SELF", "A pool pick cannot target its bettor.");
      const targetPlayer = state.players[target];
      invariant(targetPlayer?.status === "trading" && !targetPlayer.removedAt, "INVARIANT_POOL_TARGET", "A current pool target must still be trading.");
    }
  }
}

export function holderKey(holder: Holder): string {
  if (holder.kind === "player") return `player:${holder.playerId}`;
  if (holder.kind === "host") return `host:${holder.slotId}`;
  return "wrapped";
}

