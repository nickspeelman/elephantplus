import type { GameState, PauseInterval, PlayerId } from "../shared/domain";
import { pauseAdjustedMilliseconds } from "../engine/math";
import { hostActionUndoneEvent, undoneHostCommandIds } from "./reconcile";

export interface AnalyticsEvent {
  eventId?: string;
  commandId?: string;
  sessionSequence?: number;
  sequence?: number;
  timestamp: string;
  type: string;
  phase?: string | null;
  cycle?: number | null;
  scheduledPlayerId?: string | null;
  chainId?: string | null;
  decisionId?: string | null;
  decidingPlayerId?: string | null;
  affectedPlayerId?: string | null;
  affectedGiftId?: string | null;
  causationEventId?: string | null;
  data?: unknown;
}

export type QualifyingDecisionKind =
  | "pass-and-lock"
  | "pass-and-play"
  | "successful-take"
  | "blocked-take"
  | "defensive-reply";

export interface QualifyingDecision {
  playerId: PlayerId;
  timestamp: string;
  kind: QualifyingDecisionKind;
  eventId?: string;
  sessionSequence?: number;
  chainId?: string;
  scheduledPlayerId?: string;
}

export interface ActiveGap {
  from: string;
  to: string;
  activeMilliseconds: number;
  endingDecisionKind: QualifyingDecisionKind;
}

export interface PlayerDecisionAnalytics {
  playerId: PlayerId;
  firstDecisionAt?: string;
  firstDecisionWaitMilliseconds?: number;
  subsequentActiveGaps: ActiveGap[];
  qualifyingDecisions: QualifyingDecision[];
  activeUntil: string;
  terminalActiveGapMilliseconds: number;
  terminalGapIsCensored: boolean;
}

export interface PromptResolution {
  decisionId: string;
  kind: "opening" | "gift-decision" | "defensive-reply";
  playerId?: string;
  offeredAt: string;
  resolvedAt?: string;
  wallMilliseconds?: number;
  activeMilliseconds?: number;
  resolutionEventType?: string;
  chainId?: string;
  eventId?: string;
}

export interface ChainAnalytics {
  chainId: string;
  round: 2 | 3;
  scheduledPlayerId?: string;
  startedAt: string;
  endedAt?: string;
  completed: boolean;
  successfulSwapCount: number;
  deliberateTakeCount: number;
  passiveHandoffCount: number;
}

export interface TransferRecord {
  kind: "deliberate-take" | "passive-handoff";
  round: 2 | 3;
  playerId?: string;
  giftId: string;
  counterpartPlayerId?: string;
  chainId?: string;
  timestamp: string;
  eventId?: string;
  sessionSequence?: number;
}

export interface TransferCounts {
  deliberateTakes: number;
  passiveHandoffs: number;
}

export interface LockTiming {
  playerId: string;
  giftId: string;
  cause?: string;
  lockedAt: string;
  wallMillisecondsFromRound3Start: number;
  activeMillisecondsFromRound3Start: number;
  eventId?: string;
  sessionSequence?: number;
}

export interface EarlyExitTiming {
  playerId: string;
  lockedAt: string;
  exchangeClosedAt: string;
  spectatorWallMilliseconds: number;
  spectatorActiveMilliseconds: number;
}

export interface PostExitPoolEdit {
  playerId: string;
  timestamp: string;
  type: string;
  slotId?: string;
  slotIndex?: number;
  targetPlayerId?: string;
  eventId?: string;
  sessionSequence?: number;
}

export interface ForcedAction {
  playerId?: string;
  reason: string;
  timestamp: string;
  round?: number;
  chainId?: string;
  decisionId?: string;
  eventId?: string;
  sessionSequence?: number;
}

export interface GameAnalytics {
  round3StartedAt?: string;
  exchangeClosedAt?: string;
  pauseIntervals: PauseInterval[];
  decisionsByPlayer: Record<PlayerId, PlayerDecisionAnalytics>;
  promptToResolution: PromptResolution[];
  chains: ChainAnalytics[];
  transfers: {
    totals: TransferCounts;
    byGift: Record<string, TransferCounts>;
    byPlayer: Record<string, TransferCounts>;
    records: TransferRecord[];
  };
  locks: LockTiming[];
  earlyExitSpectatorTime: EarlyExitTiming[];
  postExitPoolActivity: {
    totalEdits: number;
    byPlayer: Record<string, number>;
    edits: PostExitPoolEdit[];
  };
  forcedActions: {
    total: number;
    byReason: Record<string, number>;
    actions: ForcedAction[];
  };
}

function eventData(event: AnalyticsEvent): Record<string, unknown> {
  return event.data && typeof event.data === "object" && !Array.isArray(event.data)
    ? event.data as Record<string, unknown>
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function eventSequence(event: AnalyticsEvent): number | undefined {
  return event.sessionSequence ?? event.sequence;
}

function chronological(events: AnalyticsEvent[]): AnalyticsEvent[] {
  return [...events].sort((left, right) => {
    const leftSequence = eventSequence(left);
    const rightSequence = eventSequence(right);
    if (leftSequence !== undefined && rightSequence !== undefined && leftSequence !== rightSequence) {
      return leftSequence - rightSequence;
    }
    const timeDifference = Date.parse(left.timestamp) - Date.parse(right.timestamp);
    if (timeDifference !== 0) return timeDifference;
    return (left.eventId ?? "").localeCompare(right.eventId ?? "");
  });
}

function nonnegativeWallMilliseconds(from: string, to: string): number {
  return Math.max(0, Date.parse(to) - Date.parse(from));
}

function activeMilliseconds(from: string, to: string, pauses: PauseInterval[]): number {
  return pauseAdjustedMilliseconds(from, to, pauses);
}

function findRound3Start(events: AnalyticsEvent[], state: GameState): string | undefined {
  return events.find(event => event.type === "ROUND_3_STARTED")?.timestamp ?? state.round3?.startedAt;
}

function findExchangeClose(events: AnalyticsEvent[], state: GameState): string | undefined {
  return events.find(event => event.type === "EXCHANGE_CLOSED")?.timestamp ?? state.pool.closedAt;
}

function deriveQualifyingDecisions(events: AnalyticsEvent[]): QualifyingDecision[] {
  const decisions: QualifyingDecision[] = [];
  for (const event of events) {
    const data = eventData(event);
    if (event.type === "SWAP_COMPLETED") {
      const playerId = text(data.attackerId);
      if (playerId) {
        decisions.push({
          playerId,
          timestamp: event.timestamp,
          kind: "successful-take",
          eventId: event.eventId,
          sessionSequence: eventSequence(event),
          chainId: event.chainId ?? undefined,
          scheduledPlayerId: event.scheduledPlayerId ?? undefined,
        });
      }
      continue;
    }
    if (event.type === "DECISION_RESOLVED" && number(data.round) === 3) {
      const action = text(data.action);
      const playerId = text(data.actorId) ?? event.decidingPlayerId ?? undefined;
      if (playerId && (action === "pass-and-lock" || action === "pass-and-play")) {
        decisions.push({
          playerId,
          timestamp: event.timestamp,
          kind: action,
          eventId: event.eventId,
          sessionSequence: eventSequence(event),
          chainId: event.chainId ?? undefined,
          scheduledPlayerId: event.scheduledPlayerId ?? undefined,
        });
      }
      continue;
    }
    if (event.type === "DEFENSIVE_DECISION_RESOLVED") {
      const defenderId = text(data.defenderId) ?? event.decidingPlayerId ?? undefined;
      const attackerId = text(data.attackerId);
      const choice = text(data.choice);
      if (defenderId) {
        decisions.push({
          playerId: defenderId,
          timestamp: event.timestamp,
          kind: "defensive-reply",
          eventId: event.eventId,
          sessionSequence: eventSequence(event),
          chainId: event.chainId ?? undefined,
          scheduledPlayerId: event.scheduledPlayerId ?? undefined,
        });
      }
      // An allowed take is completed by SWAP_COMPLETED. A locked defense has no
      // swap event, so the reply is also the attacker's completed gift action.
      if (choice === "lock" && attackerId) {
        decisions.push({
          playerId: attackerId,
          timestamp: event.timestamp,
          kind: "blocked-take",
          eventId: event.eventId,
          sessionSequence: eventSequence(event),
          chainId: event.chainId ?? undefined,
          scheduledPlayerId: event.scheduledPlayerId ?? undefined,
        });
      }
    }
  }
  return decisions.sort((left, right) => {
    const sequenceDifference = (left.sessionSequence ?? Number.MAX_SAFE_INTEGER)
      - (right.sessionSequence ?? Number.MAX_SAFE_INTEGER);
    return sequenceDifference || Date.parse(left.timestamp) - Date.parse(right.timestamp);
  });
}

function derivePromptResolutions(events: AnalyticsEvent[], pauses: PauseInterval[]): PromptResolution[] {
  const prompts = events.filter(event => [
    "OPENING_CALLED",
    "DECISION_OFFERED",
    "DEFENSIVE_DECISION_OFFERED",
  ].includes(event.type) && event.decisionId);

  return prompts.map(prompt => {
    const promptData = eventData(prompt);
    const decisionId = prompt.decisionId!;
    const kind: PromptResolution["kind"] = prompt.type === "OPENING_CALLED"
      ? "opening"
      : prompt.type === "DEFENSIVE_DECISION_OFFERED"
        ? "defensive-reply"
        : "gift-decision";
    const resolution = events.find(event => {
      if (Date.parse(event.timestamp) < Date.parse(prompt.timestamp)) return false;
      if (kind === "opening") return event.type === "OPENING_CONFIRMED" && event.decisionId === decisionId;
      if (kind === "defensive-reply") {
        return event.type === "DEFENSIVE_DECISION_RESOLVED" && event.decisionId === decisionId;
      }
      return event.decisionId === decisionId
        && (event.type === "DECISION_RESOLVED" || event.type === "TAKE_ATTEMPTED");
    });
    const playerId = text(promptData.actorId)
      ?? text(promptData.playerId)
      ?? text(promptData.defenderId)
      ?? prompt.decidingPlayerId
      ?? undefined;
    return {
      decisionId,
      kind,
      playerId,
      offeredAt: prompt.timestamp,
      resolvedAt: resolution?.timestamp,
      wallMilliseconds: resolution ? nonnegativeWallMilliseconds(prompt.timestamp, resolution.timestamp) : undefined,
      activeMilliseconds: resolution ? activeMilliseconds(prompt.timestamp, resolution.timestamp, pauses) : undefined,
      resolutionEventType: resolution?.type,
      chainId: prompt.chainId ?? undefined,
      eventId: prompt.eventId,
    };
  });
}

function deriveChains(events: AnalyticsEvent[]): ChainAnalytics[] {
  const groups = new Map<string, AnalyticsEvent[]>();
  for (const event of events) {
    if (!event.chainId) continue;
    const chainEvents = groups.get(event.chainId) ?? [];
    chainEvents.push(event);
    groups.set(event.chainId, chainEvents);
  }
  return [...groups.entries()].map(([chainId, chainEvents]) => {
    const ordered = chronological(chainEvents);
    const start = ordered.find(event => event.type === "ROUND_2_TURN_STARTED" || event.type === "INITIATIVE_DRAWN")
      ?? ordered[0]!;
    const end = [...ordered].reverse().find(event => event.type === "ROUND_2_TURN_ENDED" || event.type === "ROUND_3_TURN_ENDED");
    const round: 2 | 3 = ordered.some(event => event.type.startsWith("ROUND_2_") || event.phase === "round2") ? 2 : 3;
    const successfulSwapCount = ordered.filter(event =>
      event.type === "ROUND_2_SWAP_COMPLETED" || event.type === "SWAP_COMPLETED",
    ).length;
    return {
      chainId,
      round,
      scheduledPlayerId: start.scheduledPlayerId ?? text(eventData(start).scheduledPlayerId),
      startedAt: start.timestamp,
      endedAt: end?.timestamp,
      completed: Boolean(end),
      successfulSwapCount,
      deliberateTakeCount: successfulSwapCount,
      passiveHandoffCount: successfulSwapCount,
    };
  }).sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt));
}

function emptyTransferCounts(): TransferCounts {
  return { deliberateTakes: 0, passiveHandoffs: 0 };
}

function deriveTransfers(events: AnalyticsEvent[]): GameAnalytics["transfers"] {
  const records: TransferRecord[] = [];
  const byGift: Record<string, TransferCounts> = {};
  const byPlayer: Record<string, TransferCounts> = {};
  const totals = emptyTransferCounts();
  const add = (record: TransferRecord): void => {
    records.push(record);
    const gift = byGift[record.giftId] ??= emptyTransferCounts();
    const player = record.playerId ? byPlayer[record.playerId] ??= emptyTransferCounts() : undefined;
    if (record.kind === "deliberate-take") {
      totals.deliberateTakes += 1;
      gift.deliberateTakes += 1;
      if (player) player.deliberateTakes += 1;
    } else {
      totals.passiveHandoffs += 1;
      gift.passiveHandoffs += 1;
      if (player) player.passiveHandoffs += 1;
    }
  };

  for (const event of events) {
    if (event.type !== "ROUND_2_SWAP_COMPLETED" && event.type !== "SWAP_COMPLETED") continue;
    const data = eventData(event);
    const round: 2 | 3 = event.type === "ROUND_2_SWAP_COMPLETED" ? 2 : 3;
    const attackerId = text(data.actorId) ?? text(data.attackerId);
    const displacedId = text(data.displacedPlayerId);
    const targetGiftId = text(data.targetGiftId);
    const handedGiftId = text(data.handedGiftId);
    if (targetGiftId) {
      add({
        kind: "deliberate-take",
        round,
        playerId: attackerId,
        giftId: targetGiftId,
        counterpartPlayerId: displacedId,
        chainId: event.chainId ?? undefined,
        timestamp: event.timestamp,
        eventId: event.eventId,
        sessionSequence: eventSequence(event),
      });
    }
    if (handedGiftId) {
      add({
        kind: "passive-handoff",
        round,
        playerId: displacedId,
        giftId: handedGiftId,
        counterpartPlayerId: attackerId,
        chainId: event.chainId ?? undefined,
        timestamp: event.timestamp,
        eventId: event.eventId,
        sessionSequence: eventSequence(event),
      });
    }
  }
  return { totals, byGift, byPlayer, records };
}

function deriveLocks(
  events: AnalyticsEvent[],
  round3StartedAt: string | undefined,
  pauses: PauseInterval[],
): LockTiming[] {
  if (!round3StartedAt) return [];
  return events.filter(event => event.type === "GIFT_LOCKED").flatMap(event => {
    const data = eventData(event);
    const playerId = text(data.playerId) ?? event.affectedPlayerId ?? undefined;
    const giftId = text(data.giftId) ?? event.affectedGiftId ?? undefined;
    if (!playerId || !giftId) return [];
    return [{
      playerId,
      giftId,
      cause: text(data.cause),
      lockedAt: event.timestamp,
      wallMillisecondsFromRound3Start: nonnegativeWallMilliseconds(round3StartedAt, event.timestamp),
      activeMillisecondsFromRound3Start: activeMilliseconds(round3StartedAt, event.timestamp, pauses),
      eventId: event.eventId,
      sessionSequence: eventSequence(event),
    }];
  });
}

function derivePlayerDecisionAnalytics(
  state: GameState,
  qualifying: QualifyingDecision[],
  locks: LockTiming[],
  round3StartedAt: string | undefined,
  exchangeClosedAt: string | undefined,
  pauses: PauseInterval[],
): Record<PlayerId, PlayerDecisionAnalytics> {
  if (!round3StartedAt || !exchangeClosedAt) return {};
  const lockByPlayer = new Map(locks.map(lock => [lock.playerId, lock.lockedAt]));
  return Object.fromEntries(state.playerOrder.map(playerId => {
    const playerDecisions = qualifying.filter(decision => decision.playerId === playerId);
    const activeUntil = lockByPlayer.get(playerId) ?? exchangeClosedAt;
    const withinActiveWindow = playerDecisions.filter(decision => Date.parse(decision.timestamp) <= Date.parse(activeUntil));
    const first = withinActiveWindow[0];
    const subsequentActiveGaps = withinActiveWindow.slice(1).map((decision, index) => ({
      from: withinActiveWindow[index]!.timestamp,
      to: decision.timestamp,
      activeMilliseconds: activeMilliseconds(withinActiveWindow[index]!.timestamp, decision.timestamp, pauses),
      endingDecisionKind: decision.kind,
    }));
    const terminalFrom = withinActiveWindow.at(-1)?.timestamp ?? round3StartedAt;
    return [playerId, {
      playerId,
      firstDecisionAt: first?.timestamp,
      firstDecisionWaitMilliseconds: first
        ? activeMilliseconds(round3StartedAt, first.timestamp, pauses)
        : undefined,
      subsequentActiveGaps,
      qualifyingDecisions: withinActiveWindow,
      activeUntil,
      terminalActiveGapMilliseconds: activeMilliseconds(terminalFrom, activeUntil, pauses),
      terminalGapIsCensored: Date.parse(terminalFrom) < Date.parse(activeUntil),
    } satisfies PlayerDecisionAnalytics];
  }));
}

function deriveEarlyExit(
  locks: LockTiming[],
  exchangeClosedAt: string | undefined,
  pauses: PauseInterval[],
): EarlyExitTiming[] {
  if (!exchangeClosedAt) return [];
  return locks.filter(lock => Date.parse(lock.lockedAt) < Date.parse(exchangeClosedAt)).map(lock => ({
    playerId: lock.playerId,
    lockedAt: lock.lockedAt,
    exchangeClosedAt,
    spectatorWallMilliseconds: nonnegativeWallMilliseconds(lock.lockedAt, exchangeClosedAt),
    spectatorActiveMilliseconds: activeMilliseconds(lock.lockedAt, exchangeClosedAt, pauses),
  }));
}

function derivePostExitPoolActivity(
  events: AnalyticsEvent[],
  locks: LockTiming[],
  exchangeClosedAt: string | undefined,
): GameAnalytics["postExitPoolActivity"] {
  const lockedAt = new Map(locks.map(lock => [lock.playerId, lock.lockedAt]));
  const editTypes = new Set(["POOL_PICK_CHANGED", "POOL_PICK_SET", "POOL_PICK_CLEARED", "POOL_PICK_UNCHANGED"]);
  const edits: PostExitPoolEdit[] = [];
  for (const event of events) {
    if (!editTypes.has(event.type)) continue;
    const data = eventData(event);
    const playerId = text(data.bettorId) ?? event.affectedPlayerId ?? undefined;
    if (!playerId) continue;
    const exitAt = lockedAt.get(playerId);
    if (!exitAt || Date.parse(event.timestamp) < Date.parse(exitAt)) continue;
    if (exchangeClosedAt && Date.parse(event.timestamp) > Date.parse(exchangeClosedAt)) continue;
    edits.push({
      playerId,
      timestamp: event.timestamp,
      type: event.type,
      slotId: text(data.slotId),
      slotIndex: number(data.slotIndex),
      targetPlayerId: text(data.targetPlayerId),
      eventId: event.eventId,
      sessionSequence: eventSequence(event),
    });
  }
  const byPlayer: Record<string, number> = {};
  for (const edit of edits) byPlayer[edit.playerId] = (byPlayer[edit.playerId] ?? 0) + 1;
  return { totalEdits: edits.length, byPlayer, edits };
}

function deriveForcedActions(events: AnalyticsEvent[]): GameAnalytics["forcedActions"] {
  const actions: ForcedAction[] = [];
  for (const event of events) {
    if (event.type !== "DECISION_RESOLVED") continue;
    const data = eventData(event);
    const reason = text(data.action);
    if (!reason?.startsWith("forced-")) continue;
    actions.push({
      playerId: text(data.actorId) ?? event.decidingPlayerId ?? undefined,
      reason,
      timestamp: event.timestamp,
      round: number(data.round),
      chainId: event.chainId ?? undefined,
      decisionId: event.decisionId ?? undefined,
      eventId: event.eventId,
      sessionSequence: eventSequence(event),
    });
  }
  const byReason: Record<string, number> = {};
  for (const action of actions) byReason[action.reason] = (byReason[action.reason] ?? 0) + 1;
  return { total: actions.length, byReason, actions };
}

export function deriveGameAnalytics(
  inputEvents: AnalyticsEvent[],
  state: GameState,
): GameAnalytics {
  const undone = undoneHostCommandIds(inputEvents);
  const events = chronological(inputEvents.filter(({ type, commandId }) =>
    type !== hostActionUndoneEvent && (!commandId || !undone.has(commandId))));
  const pauseIntervals = structuredClone(state.pauses);
  const round3StartedAt = findRound3Start(events, state);
  const exchangeClosedAt = findExchangeClose(events, state);
  const qualifying = deriveQualifyingDecisions(events);
  const locks = deriveLocks(events, round3StartedAt, pauseIntervals);
  return {
    round3StartedAt,
    exchangeClosedAt,
    pauseIntervals,
    decisionsByPlayer: derivePlayerDecisionAnalytics(
      state,
      qualifying,
      locks,
      round3StartedAt,
      exchangeClosedAt,
      pauseIntervals,
    ),
    promptToResolution: derivePromptResolutions(events, pauseIntervals),
    chains: deriveChains(events),
    transfers: deriveTransfers(events),
    locks,
    earlyExitSpectatorTime: deriveEarlyExit(locks, exchangeClosedAt, pauseIntervals),
    postExitPoolActivity: derivePostExitPoolActivity(events, locks, exchangeClosedAt),
    forcedActions: deriveForcedActions(events),
  };
}
