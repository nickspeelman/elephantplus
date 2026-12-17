export type GameId = string;
export type PlayerId = string;
export type GiftId = string;
export type CommandId = string;
export type DecisionId = string;
export type ChainId = string;
export type BoxColor = "red" | "blue";
export type BoxContent = "good" | "zonk";
export type PrizeHostSlotId = "host-a" | "host-b";
export type HostSlotId = PrizeHostSlotId | `host-removed-${PlayerId}`;

export const RULES_VERSION = "1.0" as const;
// Retained for replaying games that used the automatic final gift lock.
export const LAST_ORDINARY_GIFT_LOCKED_REASON = "last-ordinary-gift-locked";

export type Phase =
  | "lobby"
  | "opening"
  | "round2"
  | "round3"
  | "reveal"
  | "finished";

export type Holder =
  | { kind: "player"; playerId: PlayerId }
  | { kind: "host"; slotId: HostSlotId }
  | { kind: "wrapped" };

export type LockCause = "pass" | "defensive" | "take" | "cycle" | "last-gift";

export interface OrdinaryLockState {
  d: number;
  w: number;
  s: number;
  factor: number;
  base: number;
  locked: boolean;
  lockedAt?: string;
  cause?: LockCause;
}

export interface Round2GiftCounts {
  taken: number;
  opportunities: number;
}

export interface OrdinaryGiftState {
  id: GiftId;
  kind: "ordinary";
  wrappedNumber: number;
  name?: string;
  revealedAt?: string;
  openedBy?: PlayerId;
  photoRevision: number;
  round2: Round2GiftCounts;
  lock?: OrdinaryLockState;
}

export interface BoxGiftState {
  id: GiftId;
  kind: "box";
  color: BoxColor;
  photoRevision: 0;
}

export type GiftState = OrdinaryGiftState | BoxGiftState;

export type PlayerStatus = "waiting" | "trading" | "locked";

export interface PlayerState {
  id: PlayerId;
  pseudonym: string;
  displayName: string;
  normalizedName: string;
  pronouns: string;
  joinedAt: string;
  removedAt?: string;
  tokens: number;
  poolSlotCount: number;
  status: PlayerStatus;
  lockedGiftId?: GiftId;
  lockedAt?: string;
  knownBoxes: BoxColor[];
  photoRevision: number;
}

export interface OpeningState {
  order: PlayerId[];
  cursor: number;
  called?: {
    playerId: PlayerId;
    decisionId: DecisionId;
    calledAt: string;
  };
}

export interface LastSuccessfulSwap {
  attackerId: PlayerId;
  displacedId: PlayerId;
  takenGiftId: GiftId;
  handedGiftId: GiftId;
}

export interface Round2Decision {
  id: DecisionId;
  actorId: PlayerId;
  offeredAt: string;
  legalGiftIds: GiftId[];
  opportunityEligible: boolean;
}

export interface Round2Turn {
  chainId: ChainId;
  scheduledPlayerId: PlayerId;
  actorId: PlayerId;
  lastSuccessfulSwap?: LastSuccessfulSwap;
  decision: Round2Decision;
}

export interface Round2State {
  order: PlayerId[];
  cursor: number;
  /** Recorded when the last Round 2 chain ends, before the host begins Round 3. */
  completedAt?: string;
  shieldGiftId?: GiftId;
  turn?: Round2Turn;
}

export interface RoundDividerProjection {
  completedRound: 1 | 2;
  nextRound: 2 | 3;
  title: string;
  message: string;
  hostAction: "START_ROUND_2" | "START_ROUND_3";
}

export type TargetRef =
  | { kind: "player"; playerId: PlayerId; giftId: GiftId }
  | { kind: "host"; slotId: HostSlotId; giftId: GiftId };

export interface TargetPreview {
  target: TargetRef;
  defensiveOfferProbability: number;
  takeLockProbabilityIfSwapGoesThrough: number;
  unavailableReason?: string;
}

export interface Round3Decision {
  id: DecisionId;
  actorId: PlayerId;
  offeredAt: string;
  legalTargets: TargetPreview[];
  passOptions: Array<"pass-and-lock" | "pass-and-play">;
}

export interface PendingDefense {
  id: DecisionId;
  originatingDecisionId: DecisionId;
  offeredAt: string;
  attackerId: PlayerId;
  defenderId: PlayerId;
  targetGiftId: GiftId;
  handedGiftId: GiftId;
  defenseOdds: number;
  takeLockProbabilityIfSwapGoesThrough: number;
  roll: number;
}

export interface Round3Turn {
  chainId: ChainId;
  scheduledPlayerId: PlayerId;
  actorId: PlayerId;
  decision?: Round3Decision;
  pendingDefense?: PendingDefense;
  lastSuccessfulSwap?: LastSuccessfulSwap;
  successfulSwaps: number;
  giftTakeCounts: Record<GiftId, number>;
  colorsTakenByActor: Partial<Record<PlayerId, BoxColor[]>>;
  currentOdds: Record<GiftId, number>;
}

export interface Round3State {
  startedAt: string;
  cycle: number;
  pending: PlayerId[];
  drawnThisCycle: PlayerId[];
  lastDecisionAt: Partial<Record<PlayerId, string>>;
  lastDecisionRef?: Partial<Record<PlayerId, { type: string; decisionId: DecisionId }>>;
  scheduledPlayerId?: PlayerId;
  turn?: Round3Turn;
}

export interface PoolSlot {
  id: string;
  index: number;
  bettorId: PlayerId;
  targetPlayerId?: PlayerId;
  placedAt?: string;
  prioritySequence?: number;
  updatedAt?: string;
  editSequence?: number;
}

export interface PoolState {
  revision: number;
  status: "closed" | "open" | "frozen";
  slotsByPlayer: Record<PlayerId, PoolSlot[]>;
  nextSequence: number;
  openedAt?: string;
  closedAt?: string;
}

export interface SettlementState {
  revealed: boolean;
  revealedAt?: string;
  zonkColor?: BoxColor;
  zonkHolder?: Holder;
  poolWinnerId?: PlayerId;
  winningSlotId?: string;
  noWinnerReason?: "host-held-zonk" | "no-correct-pick";
  chosenHostSlotId?: PrizeHostSlotId;
  prizeGiftId?: GiftId;
  fallbackDisposition?: string;
}

export interface PauseInterval {
  startedAt: string;
  endedAt?: string;
}

export interface GameState {
  gameId: GameId;
  code: string;
  rulesVersion: typeof RULES_VERSION;
  schemaVersion: 1;
  version: number;
  phase: Phase;
  createdAt: string;
  phaseStartedAt: string;
  rosterFrozen: boolean;
  pausedAt?: string;
  pauses: PauseInterval[];
  players: Record<PlayerId, PlayerState>;
  playerOrder: PlayerId[];
  gifts: Record<GiftId, GiftState>;
  holderByGift: Record<GiftId, Holder>;
  /** Absent on a new game until the host records the physical box setup. */
  boxContents?: Record<BoxColor, BoxContent>;
  opening?: OpeningState;
  round2?: Round2State;
  round3?: Round3State;
  pool: PoolState;
  settlement?: SettlementState;
}

export interface Principal {
  role: "host" | "player" | "system";
  playerId?: PlayerId;
}

export type EventVisibility = "public" | "host" | "player-private" | "secret";

export interface EventDraft {
  type: string;
  at: string;
  visibility: EventVisibility;
  commandId: CommandId;
  phase: Phase;
  cycle?: number;
  scheduledPlayerId?: PlayerId;
  chainId?: ChainId;
  decisionId?: DecisionId;
  principal: Principal;
  decidingPlayerId?: PlayerId;
  affectedPlayerIds?: PlayerId[];
  affectedGiftIds?: GiftId[];
  privatePlayerId?: PlayerId;
  causationId?: string;
  data: Record<string, unknown>;
}

export interface Clock { now(): string }
export interface RandomSource { next(label: string): number }
export interface IdSource { next(label: string): string }
export interface EngineContext { clock: Clock; random: RandomSource; ids: IdSource }

export interface CreateGameInput { gameId: GameId; code: string; commandId: CommandId }
export interface JoinPlayerInput { commandId: CommandId; displayName: string; pronouns: string }

export type GameCommand =
  | { type: "SET_BOX_ASSIGNMENT"; commandId: CommandId; expectedVersion: number; zonkColor: BoxColor }
  | { type: "RENAME_PLAYER"; commandId: CommandId; expectedVersion: number; playerId: PlayerId; name: string }
  | { type: "RENAME_GIFT"; commandId: CommandId; expectedVersion: number; giftId: GiftId; name: string }
  | { type: "REMOVE_PLAYER"; commandId: CommandId; expectedVersion: number; playerId: PlayerId }
  | { type: "START_OPENING"; commandId: CommandId; expectedVersion: number }
  | { type: "CALL_OPENING"; commandId: CommandId; expectedVersion: number }
  | { type: "CONFIRM_OPENING"; commandId: CommandId; expectedVersion: number; giftId: GiftId; revealedName: string }
  | { type: "START_ROUND_2"; commandId: CommandId; expectedVersion: number }
  | { type: "ROUND_2_SWAP"; commandId: CommandId; expectedVersion: number; targetGiftId: GiftId }
  | { type: "ROUND_2_PASS"; commandId: CommandId; expectedVersion: number }
  | { type: "START_ROUND_3"; commandId: CommandId; expectedVersion: number }
  | { type: "DRAW_ROUND_3"; commandId: CommandId; expectedVersion: number }
  | { type: "ROUND_3_TAKE"; commandId: CommandId; expectedVersion: number; target: { kind: "player"; playerId: PlayerId } | { kind: "host"; slotId: HostSlotId } }
  | { type: "RESOLVE_DEFENSE"; commandId: CommandId; expectedVersion: number; choice: "lock" | "allow" }
  | { type: "PASS_AND_LOCK"; commandId: CommandId; expectedVersion: number }
  | { type: "PASS_AND_PLAY"; commandId: CommandId; expectedVersion: number }
  | { type: "PAUSE_GAME"; commandId: CommandId; expectedVersion: number }
  | { type: "RESUME_GAME"; commandId: CommandId; expectedVersion: number }
  | { type: "REVEAL_BOXES"; commandId: CommandId; expectedVersion: number }
  | { type: "CHOOSE_HOST_PRIZE"; commandId: CommandId; expectedVersion: number; slotId: PrizeHostSlotId }
  | { type: "RECORD_FALLBACK"; commandId: CommandId; expectedVersion: number; disposition: string }
  | { type: "ANNOTATE_CORRECTION"; commandId: CommandId; expectedVersion: number; originalEventId: string; note: string };

export interface PoolCommand {
  type: "SET_POOL_PICK";
  commandId: CommandId;
  expectedPoolRevision: number;
  playerId: PlayerId;
  slotId: string;
  targetPlayerId: PlayerId | null;
}

export interface EngineResult { state: GameState; events: EventDraft[] }

export interface HostUndoFrame {
  originalCommandId: CommandId;
  actionLabel: string;
  before: GameState;
  invalidatedPicks: { slotId: string; editSequence: number }[];
}

export interface ReplayProjection {
  phase: Phase;
  gameVersion: number;
  poolRevision: number;
  holders: Record<GiftId, Holder>;
  tokens: Record<PlayerId, number>;
  shieldGiftId?: GiftId;
  round2Counts: Record<GiftId, Round2GiftCounts>;
  lockState: Record<GiftId, OrdinaryLockState | undefined>;
  pending: PlayerId[];
  lastDecisionAt: Partial<Record<PlayerId, string>>;
  poolSlots: Record<PlayerId, PoolSlot[]>;
  settlement?: SettlementState;
}

/** Host/export-only replay material that must never enter a public snapshot. */
export interface SecretReplayProjection {
  boxContents?: Record<BoxColor, BoxContent>;
}
