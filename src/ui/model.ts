export type ViewName = "host" | "player" | "board";

export type JsonRecord = Record<string, unknown>;

export interface PlayerView {
  id: string;
  name: string;
  pronouns: string;
  status: string;
  giftId?: string;
  giftName?: string;
  tokens?: number;
  drawWeight?: number;
  drawRank?: number;
  drawStatus?: string;
  passStatus?: string;
  decidingNow: boolean;
  scheduledNow: boolean;
  poolFavorite: boolean;
  tiedPoolFavorite: boolean;
  photoRevision?: number;
  photoUrl?: string;
  giftPhotoUrl?: string;
}

export interface GiftView {
  id: string;
  name: string;
  holderId?: string;
  holderName: string;
  holderSlotId?: string;
  holderKind?: string;
  state: string;
  lockOdds?: number;
  defensiveLockOdds?: number;
  defensiveOfferPending?: boolean;
  takeLockOdds?: number;
  unavailableReason?: string;
  photoRevision?: number;
  photoUrl?: string;
  isBox: boolean;
  boxColor?: "red" | "blue";
}

export interface PoolSlotView {
  index: number;
  targetPlayerId?: string;
  placedAt?: string;
  priority?: number;
}

export interface RoundDividerView {
  completedRound: 1 | 2;
  nextRound: 2 | 3;
  title: string;
  message: string;
  hostAction: "START_ROUND_2" | "START_ROUND_3";
}

export interface NormalizedSnapshot {
  raw: JsonRecord;
  game: JsonRecord;
  id: string;
  code: string;
  phase: string;
  archived: boolean;
  archivedAt?: string;
  roundDivider?: RoundDividerView;
  version: number;
  eventCursor: number;
  poolRevision: number;
  rosterFrozen: boolean;
  boxSetupAssigned: boolean;
  players: PlayerView[];
  gifts: GiftView[];
  order: string[];
  orderIndex: number;
  openingCalledPlayerId?: string;
  round3Cycle?: number;
  scheduledPlayerId?: string;
  nextScheduledPlayerId?: string;
  decisionPlayerId?: string;
  prompt: string;
  legalActions: string[];
  legalTargets: GiftView[];
  pendingDefense?: JsonRecord;
  recentEvents: JsonRecord[];
  ownPlayerId?: string;
  ownGiftId?: string;
  poolOpen: boolean;
  poolSlots: PoolSlotView[];
  poolLeaders: string[];
  joinUrl?: string;
  revealed: boolean;
  settlement?: JsonRecord;
  feedbackSubmitted: boolean;
}

export interface PublicEventView {
  key: string;
  id?: string;
  sequence?: number;
  type: string;
  timestamp?: string;
  data: JsonRecord;
  giftId?: string;
  beforeOdds?: number;
  afterOdds?: number;
}

export interface SettlementView {
  redResult: string;
  blueResult: string;
  redHolderName: string;
  blueHolderName: string;
  zonkHolderName: string;
  poolWinnerName?: string;
  poolMessage: string;
  prizeMessage?: string;
}

export const tradingOverMessage = "Trading is over. Everyone has locked a gift or is holding a Mystery Box.";
export const lockCooldownNote = "Most odds gained in a swap chain cool off at turn end. A host trade keeps the full gains on unlocked gifts.";

export function asRecord(value: unknown): JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function pick(source: JsonRecord, ...keys: string[]): unknown {
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) return source[key];
  }
  return undefined;
}

export function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function numeric(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function probabilityPercent(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return value >= 0 && value <= 1 ? value * 100 : value;
}

export function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function normalizePlayer(value: unknown, leaders: Set<string>): PlayerView {
  const p = asRecord(value);
  const gift = asRecord(pick(p, "gift", "holding"));
  const id = text(pick(p, "id", "playerId", "participantId", "seatId"));
  const favorite = leaders.has(id) || bool(pick(p, "poolFavorite", "isPoolFavorite"));
  return {
    id,
    name: text(pick(p, "name", "displayName"), "Unnamed player"),
    pronouns: text(pick(p, "pronouns"), "pronouns not listed"),
    status: text(pick(p, "status", "roundStatus", "initiativeStatus"), "Waiting"),
    giftId: text(pick(p, "giftId")) || text(pick(gift, "id", "giftId")) || undefined,
    giftName:
      text(pick(p, "giftName")) || text(pick(gift, "name", "label")) || undefined,
    tokens:
      typeof pick(p, "tokens", "tokenBalance") === "number"
        ? numeric(pick(p, "tokens", "tokenBalance"))
        : undefined,
    drawWeight:
      typeof pick(p, "drawWeight", "weight") === "number"
        ? numeric(pick(p, "drawWeight", "weight"))
        : undefined,
    drawRank:
      typeof pick(p, "drawRank", "rank") === "number"
        ? numeric(pick(p, "drawRank", "rank"))
        : undefined,
    drawStatus: text(pick(p, "drawStatus")) || undefined,
    passStatus: text(pick(p, "passStatus", "eligibility")) || undefined,
    decidingNow: bool(pick(p, "decidingNow", "isDecisionMaker")),
    scheduledNow: bool(pick(p, "scheduledNow", "isScheduled")),
    poolFavorite: favorite,
    tiedPoolFavorite: bool(pick(p, "tiedPoolFavorite")),
    photoRevision:
      typeof pick(p, "photoRevision") === "number" ? numeric(pick(p, "photoRevision")) : undefined,
    photoUrl: text(pick(p, "photoUrl", "thumbnailUrl")) || undefined,
  };
}

const giftNameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function compareGiftNames(left: GiftView, right: GiftView): number {
  return giftNameOrder.compare(left.name, right.name)
    || giftNameOrder.compare(left.holderName, right.holderName)
    || left.id.localeCompare(right.id);
}

function normalizeGift(value: unknown): GiftView {
  const g = asRecord(value);
  const holder = asRecord(pick(g, "holder", "owner"));
  const explicitState = text(pick(g, "state", "status"));
  const kind = text(pick(g, "kind", "type")).toLowerCase();
  const name = text(pick(g, "name", "label", "color"), "Wrapped gift");
  const box = bool(pick(g, "isBox", "mysteryBox")) || kind.includes("box") || /^(red|blue)( mystery)? box$/i.test(name);
  const color = text(pick(g, "color")).toLowerCase() || name.match(/\b(red|blue)\b/i)?.[1]?.toLowerCase();
  const state = explicitState || (bool(pick(g, "locked"))
    ? "Locked"
    : bool(pick(g, "shielded"))
      ? "Shielded"
      : box
        ? "Mystery Box · always unlocked"
        : text(pick(holder, "kind")) === "wrapped"
          ? "Wrapped"
          : "Available");
  const holderSlotId = text(pick(g, "slotId", "holderSlotId")) || text(pick(holder, "slotId")) || undefined;
  return {
    id: text(pick(g, "id", "giftId")),
    name,
    holderId: text(pick(g, "holderId", "ownerId")) || text(pick(holder, "id", "playerId")) || undefined,
    holderName:
      text(pick(g, "holderName", "ownerName")) || text(pick(holder, "name", "displayName")) || "Host",
    holderSlotId,
    holderKind: text(pick(g, "holderKind")) || text(pick(holder, "kind")) || (holderSlotId ? "host" : undefined),
    state,
    lockOdds:
      typeof pick(g, "lockOdds", "currentOdds", "current") === "number"
        ? numeric(pick(g, "lockOdds", "currentOdds", "current"))
        : undefined,
    defensiveLockOdds: probabilityPercent(pick(g, "defensiveLockOdds", "defenseOdds")),
    defensiveOfferPending: pick(g, "defensiveOfferPending") === true,
    takeLockOdds: probabilityPercent(pick(g, "takeLockOdds", "spontaneousLockOdds")),
    unavailableReason: text(pick(g, "unavailableReason", "disabledReason")) || undefined,
    photoRevision:
      typeof pick(g, "photoRevision") === "number" ? numeric(pick(g, "photoRevision")) : undefined,
    photoUrl: text(pick(g, "photoUrl", "thumbnailUrl")) || undefined,
    isBox: box,
    boxColor: box && (color === "red" || color === "blue") ? color : undefined,
  };
}

function unwrap(raw: unknown): JsonRecord {
  const first = asRecord(raw);
  const nested = asRecord(pick(first, "snapshot", "hostSnapshot", "playerSnapshot"));
  return Object.keys(nested).length ? nested : first;
}

function normalizeRoundDivider(value: unknown): RoundDividerView | undefined {
  const divider = asRecord(value);
  const completedRound = numeric(pick(divider, "completedRound"));
  const nextRound = numeric(pick(divider, "nextRound"));
  const hostAction = text(pick(divider, "hostAction"));
  if ((completedRound !== 1 && completedRound !== 2) || (nextRound !== 2 && nextRound !== 3)) return undefined;
  if (hostAction !== "START_ROUND_2" && hostAction !== "START_ROUND_3") return undefined;
  return {
    completedRound,
    nextRound,
    title: text(pick(divider, "title"), `Round ${completedRound} complete`),
    message: text(pick(divider, "message"), `The host will begin Round ${nextRound} when the room is ready.`),
    hostAction,
  };
}

export function normalizeSnapshot(rawValue: unknown): NormalizedSnapshot {
  const raw = unwrap(rawValue);
  const game = asRecord(pick(raw, "game", "session"));
  const publicState = asRecord(pick(raw, "public", "publicBoard", "board"));
  const playerState = asRecord(pick(raw, "player", "self", "private"));
  const hostState = asRecord(pick(raw, "host", "console"));
  const state = Object.keys(publicState).length ? publicState : raw;
  const opening = asRecord(pick(state, "opening"));
  const round2 = asRecord(pick(state, "round2"));
  const round3 = asRecord(pick(state, "round3"));
  const pendingDefense = asRecord(pick(hostState, "pendingDefense") ?? pick(state, "pendingDefense") ?? pick(round3, "pendingDefense"));
  const phaseHint = text(pick(game, "phase")) || text(pick(state, "phase")) || text(pick(raw, "phase"), "lobby");
  const archived = bool(pick(state, "archived"), bool(pick(game, "archived"), bool(pick(raw, "archived"))));
  const archivedAt = text(pick(state, "archivedAt")) || text(pick(game, "archivedAt")) || text(pick(raw, "archivedAt")) || undefined;
  const roundDivider = normalizeRoundDivider(pick(state, "roundDivider") ?? pick(raw, "roundDivider"));
  const initiative = (() => {
    const direct = asRecord(pick(state, "initiative", "orderState"));
    if (Object.keys(direct).length) return direct;
    if (phaseHint === "opening") return { ...opening, index: pick(opening, "cursor") };
    if (phaseHint === "round2") return { ...round2, index: pick(round2, "cursor") };
    return round3;
  })();
  const pool = asRecord(pick(raw, "pool", "zonkPool"));
  const settlement = asRecord(pick(state, "settlement", "result", "results") ?? pick(raw, "settlement", "result", "results"));
  const publicPool = asRecord(pick(state, "pool"));
  const leaderIds = (asArray(pick(pool, "leaderPlayerIds", "leaders", "favoritePlayerIds")).length
    ? asArray(pick(pool, "leaderPlayerIds", "leaders", "favoritePlayerIds"))
    : asArray(pick(publicPool, "leaderPlayerIds", "leaders", "favoritePlayerIds")))
    .filter((v): v is string => typeof v === "string");
  const leaders = new Set(leaderIds);
  const playerValues = asArray(pick(state, "players", "roster")).length
    ? asArray(pick(state, "players", "roster"))
    : asArray(pick(raw, "players", "roster"));
  const giftValues = asArray(pick(state, "gifts", "holdings")).length
    ? asArray(pick(state, "gifts", "holdings"))
    : asArray(pick(raw, "gifts", "holdings"));
  const weightByPlayer = new Map(
    asArray(pick(round3, "weights")).map((value) => {
      const row = asRecord(value);
      return [text(pick(row, "playerId", "id")), row] as const;
    }),
  );
  const players = playerValues.map((p) => {
    const normalized = normalizePlayer(p, leaders);
    const weight = weightByPlayer.get(normalized.id);
    if (weight) {
      normalized.drawWeight = typeof pick(weight, "weight", "drawWeight") === "number" ? numeric(pick(weight, "weight", "drawWeight")) : normalized.drawWeight;
      normalized.passStatus = text(pick(weight, "passStatus", "status")) || normalized.passStatus;
      normalized.drawStatus = text(pick(weight, "drawStatus")) || normalized.drawStatus;
      normalized.scheduledNow = normalized.passStatus === "current-scheduled-turn";
    }
    return normalized;
  });
  const gifts = giftValues.map(normalizeGift);
  if (phaseHint === "opening") {
    gifts.sort((left, right) => {
      const leftWrapped = left.holderKind === "wrapped";
      const rightWrapped = right.holderKind === "wrapped";
      if (leftWrapped && rightWrapped) return compareGiftNames(left, right);
      return Number(rightWrapped) - Number(leftWrapped);
    });
  }
  const publicDecision = asRecord(pick(round3, "decision", "currentDecision", "pendingDecision"));
  const previewRows = asArray(pick(round3, "legalTargets", "targetPreviews")).length
    ? asArray(pick(round3, "legalTargets", "targetPreviews"))
    : asArray(pick(publicDecision, "legalTargets", "targets"));
  for (const value of previewRows) {
    const row = asRecord(value);
    const target = asRecord(pick(row, "target"));
    const giftId = text(pick(row, "giftId", "targetGiftId")) || text(pick(target, "giftId"));
    const gift = gifts.find((candidate) => candidate.id === giftId);
    if (!gift) continue;
    const defensive = pick(row, "defensiveLockOdds", "defenseOdds", "defensiveOfferProbability");
    const take = pick(row, "takeLockOdds", "spontaneousLockOdds", "takeLockProbabilityIfSwapGoesThrough");
    gift.defensiveLockOdds = probabilityPercent(defensive) ?? gift.defensiveLockOdds;
    gift.takeLockOdds = probabilityPercent(take) ?? gift.takeLockOdds;
    gift.unavailableReason = text(pick(row, "unavailableReason", "disabledReason")) || gift.unavailableReason;
  }
  const photoData = asRecord(pick(raw, "photoData") ?? pick(state, "photoData"));
  const photoRevisions = asArray(pick(raw, "photoRevisions"));
  for (const value of photoRevisions) {
    const revision = asRecord(value);
    const kind = text(pick(revision, "kind", "type"));
    const subjectId = text(pick(revision, "subjectId", "subject_id", "id"));
    const revisionNumber = numeric(pick(revision, "revision"));
    const present = bool(pick(revision, "present"), true);
    if (kind === "player") {
      const player = players.find((candidate) => candidate.id === subjectId);
      if (player) player.photoRevision = present ? revisionNumber : undefined;
    } else if (kind === "gift") {
      const gift = gifts.find((candidate) => candidate.id === subjectId);
      if (gift) gift.photoRevision = present ? revisionNumber : undefined;
    }
  }
  for (const gift of gifts) gift.photoUrl = gift.photoUrl || text(photoData[`gift:${gift.id}`]) || undefined;
  for (const player of players) {
    const gift = gifts.find((candidate) => candidate.id === player.giftId);
    if (gift && !player.giftName) player.giftName = gift.name;
    if (gift) player.giftPhotoUrl = gift.photoUrl;
    if (player.poolFavorite && leaderIds.length > 1) player.tiedPoolFavorite = true;
    player.photoUrl = player.photoUrl || text(photoData[`player:${player.id}`]) || undefined;
  }
  const legal = asRecord(pick(hostState, "legal", "available"));
  const rawTargets = asArray(pick(hostState, "legalTargets", "targets")).length
    ? asArray(pick(hostState, "legalTargets", "targets"))
    : asArray(pick(legal, "targets"));
  const own = asRecord(pick(playerState, "player", "seat"));
  const promptValue = pick(hostState, "prompt", "spokenPrompt") ?? pick(state, "prompt", "spokenPrompt");
  const promptRecord = asRecord(promptValue);
  const orderRaw = asArray(pick(initiative, "order", "playerIds")).length
    ? asArray(pick(initiative, "order", "playerIds"))
    : asArray(pick(state, "order", "initiativeOrder"));
  const actionsRaw = asArray(pick(hostState, "legalActions", "actions")).length
    ? asArray(pick(hostState, "legalActions", "actions"))
    : asArray(pick(legal, "actions"));
  const poolSlots = asArray(pick(pool, "slots", "mySlots")).map((slot, index) => {
    const s = asRecord(slot);
    return {
      index: numeric(pick(s, "index", "slotIndex"), index),
      targetPlayerId: text(pick(s, "targetPlayerId", "playerId")) || undefined,
      placedAt: text(pick(s, "placedAt", "createdAt")) || undefined,
      priority:
        typeof pick(s, "prioritySequence", "priority", "sequence") === "number"
          ? numeric(pick(s, "prioritySequence", "priority", "sequence"))
          : undefined,
    };
  });
  const phase = phaseHint;
  const scheduledPlayerId =
    text(pick(initiative, "scheduledPlayerId", "currentPlayerId", "calledPlayerId")) || text(pick(state, "scheduledPlayerId")) || undefined;
  const decisionPlayerId =
    text(pick(state, "decisionPlayerId", "currentDecisionMakerId", "actorId")) || text(pick(round2, "decidingPlayerId")) || text(pick(round3, "decidingPlayerId")) || undefined;
  for (const player of players) {
    player.scheduledNow = player.scheduledNow || player.id === scheduledPlayerId;
    player.decidingNow = player.decidingNow || player.id === decisionPlayerId;
  }
  const eligibleByWeight = players
    .filter((player) => player.drawWeight !== undefined && /awaiting|pending/i.test(player.passStatus ?? ""))
    .sort((left, right) => (right.drawWeight ?? 0) - (left.drawWeight ?? 0));
  let previousWeight: number | undefined;
  let previousRank = 0;
  eligibleByWeight.forEach((player, index) => {
    const weight = player.drawWeight!;
    const rank = previousWeight !== undefined && weight === previousWeight ? previousRank : index + 1;
    player.drawRank = rank;
    previousWeight = weight;
    previousRank = rank;
  });
  return {
    raw,
    game,
    id: text(pick(game, "id", "gameId")) || text(pick(state, "gameId", "id")) || text(pick(raw, "gameId", "id")),
    code: text(pick(game, "code", "joinCode")) || text(pick(state, "gameCode", "code", "joinCode")) || text(pick(raw, "gameCode", "code")),
    phase,
    archived,
    archivedAt,
    roundDivider,
    version: numeric(pick(game, "version", "gameVersion"), numeric(pick(state, "gameVersion", "version"), numeric(pick(raw, "gameVersion", "version")))),
    eventCursor: numeric(pick(state, "eventCursor", "ledgerSequence"), numeric(pick(raw, "eventCursor", "ledgerSequence"))),
    poolRevision: numeric(pick(game, "poolRevision"), numeric(pick(pool, "revision", "version"), numeric(pick(state, "poolRevision")))),
    rosterFrozen: bool(pick(game, "rosterFrozen"), bool(pick(state, "rosterFrozen"), phase !== "lobby")),
    boxSetupAssigned: bool(pick(hostState, "boxSetupAssigned")),
    players,
    gifts,
    order: orderRaw.filter((v): v is string => typeof v === "string"),
    orderIndex: numeric(pick(initiative, "index", "orderIndex", "scheduledIndex"), -1),
    openingCalledPlayerId: text(pick(opening, "calledPlayerId")) || undefined,
    round3Cycle: numeric(pick(round3, "cycle")) || undefined,
    scheduledPlayerId,
    nextScheduledPlayerId:
      text(pick(initiative, "nextScheduledPlayerId", "nextPlayerId")) || text(pick(state, "nextScheduledPlayerId")) || undefined,
    decisionPlayerId,
    prompt:
      text(promptValue) || text(pick(promptRecord, "text", "message")) || "Waiting for the next host action.",
    legalActions: actionsRaw
      .map((a) => (typeof a === "string" ? a : text(pick(asRecord(a), "type", "id", "action"))))
      .filter(Boolean),
    legalTargets: rawTargets.map(normalizeGift),
    pendingDefense: Object.keys(pendingDefense).length ? pendingDefense : undefined,
    recentEvents: asArray(pick(raw, "recentEvents", "events")).map(asRecord),
    ownPlayerId:
      text(pick(playerState, "playerId", "id")) || text(pick(own, "id", "playerId")) || undefined,
    ownGiftId:
      text(pick(playerState, "giftId")) || text(pick(own, "giftId")) || undefined,
    poolOpen: bool(pick(pool, "open", "isOpen"), text(pick(pool, "status"), text(pick(publicPool, "status"))) === "open"),
    poolSlots,
    poolLeaders: leaderIds,
    joinUrl: text(pick(raw, "joinUrl") ?? pick(game, "joinUrl")) || undefined,
    revealed: bool(pick(settlement, "revealed", "boxesRevealed"), phase === "finished"),
    settlement: Object.keys(settlement).length ? settlement : undefined,
    feedbackSubmitted: bool(pick(playerState, "feedbackSubmitted") ?? pick(raw, "feedbackSubmitted")),
  };
}

export function routeView(search = window.location.search): ViewName {
  const view = new URLSearchParams(search).get("view");
  return view === "host" || view === "board" ? view : "player";
}

export function gameFromSearch(search = window.location.search): string {
  const params = new URLSearchParams(search);
  return params.get("game")?.trim() ?? params.get("code")?.trim() ?? "";
}

export function takeRecoveryInvite(url = window.location.href): { gameCode: string; token: string } | undefined {
  const parsed = new URL(url);
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ""));
  const compact = params.get("r")?.match(/^([2-9A-HJ-NP-Z]{6})\.([a-z]{12}|[2-9A-HJ-NP-Z]{10})$/iu);
  const token = compact?.[2] ?? params.get("recover") ?? params.get("recovery");
  if (!token) return undefined;
  const gameCode = compact?.[1]?.toUpperCase() ?? gameFromSearch(parsed.search);
  if (typeof window !== "undefined") {
    parsed.hash = "";
    if (compact && gameCode) parsed.searchParams.set("game", gameCode);
    window.history.replaceState(null, "", `${parsed.pathname}${parsed.search}`);
  }
  return { gameCode, token };
}

export function formatAge(milliseconds: number): string {
  if (milliseconds < 5_000) return "just now";
  const seconds = Math.floor(milliseconds / 1_000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ago`;
}

export function playerName(snapshot: NormalizedSnapshot, id?: string): string {
  if (!id) return "—";
  return snapshot.players.find((p) => p.id === id)?.name ?? id;
}

export function publicBoardFromResponse(value: unknown): unknown {
  const root = asRecord(value);
  const nestedRoot = asRecord(root.snapshot);
  const board = asRecord(pick(root, "publicBoard", "public", "board") ?? pick(nestedRoot, "publicBoard", "public", "board"));
  if (!Object.keys(board).length) return value;
  const joinUrl = pick(root, "joinUrl") ?? pick(nestedRoot, "joinUrl");
  return joinUrl ? { ...board, joinUrl } : board;
}

export function normalizePublicEvent(value: unknown): PublicEventView {
  const event = asRecord(value);
  const data = asRecord(pick(event, "data", "payload"));
  const id = text(pick(event, "id", "eventId")) || undefined;
  const sequenceValue = pick(event, "sequence");
  const sequence = typeof sequenceValue === "number" && Number.isFinite(sequenceValue) ? sequenceValue : undefined;
  const type = text(pick(event, "type", "eventType"), "GAME_UPDATED");
  const timestamp = text(pick(event, "timestamp", "at")) || undefined;
  const giftId = text(pick(data, "giftId", "targetGiftId")) || text(pick(event, "giftId", "targetGiftId")) || undefined;
  const beforeValue = pick(data, "before", "beforeOdds", "currentBefore", "baseBefore") ?? pick(event, "beforeOdds");
  const afterValue = pick(data, "after", "afterOdds", "currentAfter", "baseAfter") ?? pick(event, "afterOdds");
  const beforeOdds = typeof beforeValue === "number" && Number.isFinite(beforeValue) ? beforeValue : undefined;
  const afterOdds = typeof afterValue === "number" && Number.isFinite(afterValue) ? afterValue : undefined;
  const fallback = `${type}:${timestamp ?? ""}:${giftId ?? ""}:${JSON.stringify(data)}`;
  return {
    key: id ?? (sequence !== undefined ? `sequence:${sequence}` : fallback),
    id,
    sequence,
    type,
    timestamp,
    data,
    giftId,
    beforeOdds,
    afterOdds,
  };
}

export function settlementView(snapshot: NormalizedSnapshot): SettlementView {
  const settlement = snapshot.settlement ?? {};
  const zonkColor = text(pick(settlement, "zonkColor")).toLowerCase();
  const redResult = zonkColor === "red" ? "Zonk" : zonkColor === "blue" ? "Good prize" : "Revealed";
  const blueResult = zonkColor === "blue" ? "Zonk" : zonkColor === "red" ? "Good prize" : "Revealed";
  const holder = asRecord(pick(settlement, "zonkHolder"));
  const zonkHolderName = text(pick(holder, "kind")) === "player"
    ? playerName(snapshot, text(pick(holder, "playerId")))
    : text(pick(holder, "kind")) === "host"
      ? "Host"
      : "Unknown";
  const winnerId = text(pick(settlement, "poolWinnerId"));
  const poolWinnerName = winnerId ? playerName(snapshot, winnerId) : undefined;
  const noWinnerReason = text(pick(settlement, "noWinnerReason"));
  const poolMessage = poolWinnerName
    ? `${poolWinnerName} made the earliest uninterrupted correct pick.`
    : noWinnerReason === "host-held-zonk"
      ? "The zonk stayed with the host, so there is no direct pool winner."
      : "No surviving pool pick named the final zonk holder."
  const prizeGiftId = text(pick(settlement, "prizeGiftId"));
  const prizeGift = snapshot.gifts.find((gift) => gift.id === prizeGiftId);
  const fallbackDisposition = text(pick(settlement, "fallbackDisposition"));
  const prizeMessage = prizeGift && poolWinnerName
    ? `${poolWinnerName} chose ${prizeGift.name} from the host table.`
    : fallbackDisposition || undefined;
  const redHolderName = snapshot.gifts.find((gift) => gift.boxColor === "red")?.holderName ?? (zonkColor === "red" ? zonkHolderName : "Unknown");
  const blueHolderName = snapshot.gifts.find((gift) => gift.boxColor === "blue")?.holderName ?? (zonkColor === "blue" ? zonkHolderName : "Unknown");
  return { redResult, blueResult, redHolderName, blueHolderName, zonkHolderName, poolWinnerName, poolMessage, prizeMessage };
}
