import type { GameState, TargetPreview } from "../shared/domain";
import { getHostProjection, getPlayerProjection, getPublicProjection } from "../engine/projections";
import { giftOfPlayer, takeLockOddsForGift } from "../engine/state";
import { heldGiftForPhoto } from "./photos";

function namedPlayer(state: GameState, playerId?: string): string {
  if (!playerId) return "the next player";
  const player = state.players[playerId];
  return player ? `${player.displayName} (${player.pronouns})` : "the next player";
}

function targetRows(state: GameState, targets: TargetPreview[]): Record<string, unknown>[] {
  return targets.map((preview) => {
    const gift = state.gifts[preview.target.giftId];
    const holder = preview.target.kind === "player"
      ? state.players[preview.target.playerId]?.displayName
      : "Host";
    return {
      id: preview.target.giftId,
      giftId: preview.target.giftId,
      kind: gift?.kind,
      name: gift?.kind === "ordinary" ? gift.name : gift ? `Mystery Box ${gift.color}` : "Gift",
      holderName: holder,
      holderId: preview.target.kind === "player" ? preview.target.playerId : undefined,
      holderKind: preview.target.kind,
      slotId: preview.target.kind === "host" ? preview.target.slotId : undefined,
      lockOdds: preview.target.kind === "host" && gift?.kind === "ordinary" && gift.lock
        ? Math.min(100, gift.lock.base) : undefined,
      defensiveLockOdds: preview.defensiveOfferProbability,
      takeLockOdds: preview.target.kind === "host" ? takeLockOddsForGift(state, preview.target.giftId) : preview.takeLockProbabilityIfSwapGoesThrough,
      unavailableReason: preview.unavailableReason,
    };
  });
}

function unavailableReason(state: GameState, giftId: string, actorId?: string): string | undefined {
  if (!actorId) return undefined;
  const gift = state.gifts[giftId];
  const holder = state.holderByGift[giftId];
  if (!gift || !holder || holder.kind === "wrapped") return "Not available yet.";
  if (holder.kind === "player" && holder.playerId === actorId) return "Already held by the decision-maker.";
  if (gift.kind === "ordinary" && gift.lock?.locked) return "Locked gifts cannot be taken.";
  if (holder.kind === "player" && state.players[holder.playerId]?.status === "locked") return "The holder is out of trading.";
  if (state.phase === "round2" && state.round2?.turn) {
    const turn = state.round2.turn;
    if (gift.kind !== "ordinary" || holder.kind === "host") return "Mystery Boxes and host gifts are not available in Round 2.";
    if (state.round2.shieldGiftId === giftId) return "Shielded until someone chooses to pass or Round 2 ends.";
    if (turn.lastSuccessfulSwap?.attackerId === holder.playerId) return "No immediate swap-back.";
    if (state.players[actorId]?.tokens === 0) return "No swap tokens remaining.";
    if (!turn.decision.legalGiftIds.includes(giftId)) return "Unavailable for this decision.";
  }
  if (state.phase === "round3" && state.round3?.turn) {
    const turn = state.round3.turn;
    if (holder.kind === "player" && turn.lastSuccessfulSwap?.attackerId === holder.playerId) {
      return "No immediate swap-back.";
    }
    const heldGiftId = giftOfPlayer(state, actorId);
    if (holder.kind === "host" && heldGiftId && state.gifts[heldGiftId]?.kind === "box") {
      return "A Mystery Box cannot return to the host.";
    }
    if (gift.kind === "box" && (turn.colorsTakenByActor[actorId] ?? []).includes(gift.color)) {
      return `Already took the ${gift.color} Mystery Box this turn.`;
    }
    if (turn.decision && !turn.decision.legalTargets.some((preview) => preview.target.giftId === giftId)) {
      return "Unavailable for this decision.";
    }
  }
  return undefined;
}

export function hostControls(state: GameState): Record<string, unknown> {
  let prompt = "Waiting for the next host action.";
  let decisionPlayerId: string | undefined;
  let legalActions: string[] = [];
  let legalTargets: Record<string, unknown>[] = [];
  let pendingDefense: Record<string, unknown> | undefined;

  if (state.pausedAt) {
    prompt = "The game is paused. Resume when the room is ready.";
    legalActions = ["RESUME_GAME"];
  } else if (state.phase === "lobby") {
    if (!state.boxContents) {
      prompt = "Record which Mystery Box contains the zonk before starting Round 1.";
      legalActions = ["SET_BOX_ASSIGNMENT"];
    } else {
      prompt = state.playerOrder.length
        ? `Confirm the ${state.playerOrder.length}-player roster, then start Round 1.`
        : "Invite players with the join link.";
      legalActions = ["SET_BOX_ASSIGNMENT", ...(state.playerOrder.length > 0 ? ["START_OPENING"] : [])];
    }
  } else if (state.phase === "opening" && state.opening) {
    const playerId = state.opening.order[state.opening.cursor];
    decisionPlayerId = playerId;
    if (playerId) {
      prompt = `${namedPlayer(state, playerId)}, choose a wrapped gift. Record its name, then confirm.`;
      legalActions = ["CONFIRM_OPENING"];
    } else {
      prompt = "All gifts are open. Start Round 2.";
      legalActions = ["START_ROUND_2"];
    }
  } else if (state.phase === "round2" && state.round2?.turn) {
    const turn = state.round2.turn;
    decisionPlayerId = turn.actorId;
    prompt = `${namedPlayer(state, turn.actorId)}, swap or pass?`;
    legalActions = ["ROUND_2_PASS"];
    if (turn.decision.legalGiftIds.length && state.players[turn.actorId]?.tokens) legalActions.unshift("ROUND_2_SWAP");
    legalTargets = turn.decision.legalGiftIds.map((giftId) => {
      const gift = state.gifts[giftId];
      const holder = state.holderByGift[giftId];
      return {
        id: giftId,
        giftId,
        name: gift?.kind === "ordinary" ? gift.name : "Gift",
        holderId: holder?.kind === "player" ? holder.playerId : undefined,
        holderName: holder?.kind === "player" ? state.players[holder.playerId]?.displayName : "Host",
      };
    });
  } else if (
    state.phase === "round2"
    && state.round2
    && state.round2.cursor >= state.round2.order.length
    && !state.round2.turn
  ) {
    prompt = "Round 2 is complete. Begin Round 3 when the room is ready.";
    legalActions = ["START_ROUND_3"];
  } else if (state.phase === "round3" && state.round3) {
    const turn = state.round3.turn;
    if (!turn) {
      prompt = "Draw the next scheduled player.";
      legalActions = ["DRAW_ROUND_3"];
    } else if (turn.pendingDefense) {
      const defense = turn.pendingDefense;
      decisionPlayerId = defense.defenderId;
      const gift = state.gifts[defense.targetGiftId];
      prompt = `${namedPlayer(state, defense.defenderId)}, lock ${gift?.kind === "ordinary" ? gift.name : "the gift"} or allow the swap?`;
      legalActions = ["RESOLVE_DEFENSE_LOCK", "RESOLVE_DEFENSE_ALLOW"];
      pendingDefense = {
        defenderId: defense.defenderId,
        attackerId: defense.attackerId,
        targetGiftId: defense.targetGiftId,
        defenseOdds: defense.defenseOdds,
        roll: defense.roll,
      };
    } else if (turn.decision) {
      decisionPlayerId = turn.actorId;
      const heldGiftId = giftOfPlayer(state, turn.actorId);
      const holdsBox = heldGiftId ? state.gifts[heldGiftId]?.kind === "box" : false;
      prompt = holdsBox
        ? `${namedPlayer(state, turn.actorId)}, take a gift or pass and play?`
        : `${namedPlayer(state, turn.actorId)}, take a gift, pass and lock, or pass and play?`;
      legalActions = [
        ...(turn.decision.legalTargets.length ? ["ROUND_3_TAKE"] : []),
        ...turn.decision.passOptions.map((option) =>
          option === "pass-and-lock" ? "PASS_AND_LOCK" : "PASS_AND_PLAY"),
      ];
      legalTargets = targetRows(state, turn.decision.legalTargets);
    }
  } else if (state.phase === "reveal") {
    if (!state.settlement?.revealed) {
      prompt = "The pool is closed. Reveal the Mystery Boxes.";
      legalActions = ["REVEAL_BOXES"];
    } else if (state.settlement.poolWinnerId && !state.settlement.chosenHostSlotId) {
      prompt = `${namedPlayer(state, state.settlement.poolWinnerId)} chooses a host gift.`;
      legalActions = ["CHOOSE_HOST_PRIZE"];
    } else if (!state.settlement.poolWinnerId && !state.settlement.fallbackDisposition) {
      prompt = "Record how the host handled the unclaimed prizes.";
      legalActions = ["RECORD_FALLBACK"];
    } else {
      prompt = "Settlement is complete.";
    }
  } else if (state.phase === "finished") {
    prompt = "The exchange is complete. Export the game history when ready.";
  }

  if (!state.pausedAt && !["lobby", "finished"].includes(state.phase)) legalActions.push("PAUSE_GAME");
  return {
    prompt,
    decisionPlayerId,
    legalActions,
    legalTargets,
    pendingDefense,
    boxSetupAssigned: Boolean(state.boxContents),
  };
}

export function augmentPublic(state: GameState, asOf: string, joinUrl?: string, favoritePlayerIds?: string[]): Record<string, unknown> {
  const publicProjection = getPublicProjection(state, asOf, favoritePlayerIds);
  delete publicProjection.poolRevision;
  const controls = hostControls(state);
  const scheduledPlayerId = state.phase === "opening"
    ? state.opening?.order[state.opening.cursor]
    : state.phase === "round2"
      ? state.round2?.turn?.scheduledPlayerId ?? state.round2?.order[state.round2.cursor]
      : state.phase === "round3"
        ? state.round3?.scheduledPlayerId
        : undefined;
  const weightByPlayer = new Map(
    (((publicProjection.round3 as { weights?: Array<Record<string, unknown>> } | undefined)?.weights) ?? [])
      .map((row) => [row.playerId as string, row]),
  );
  const eligibleWeights = [...weightByPlayer.values()]
    .filter((row) => row.eligibleForNextDraw && typeof row.weight === "number")
    .sort((left, right) => (right.weight as number) - (left.weight as number));
  const ranks = new Map<string, number>();
  let previousWeight: number | undefined;
  let currentRank = 0;
  eligibleWeights.forEach((row, index) => {
    const weight = row.weight as number;
    if (previousWeight === undefined || weight !== previousWeight) currentRank = index + 1;
    ranks.set(row.playerId as string, currentRank);
    previousWeight = weight;
  });
  const players = (publicProjection.players as Array<Record<string, unknown>>).map((player) => {
    const id = player.id as string;
    const giftId = player.giftId as string | undefined;
    const gift = giftId ? state.gifts[giftId] : undefined;
    const weight = weightByPlayer.get(id);
    const drawStatus = state.phase !== "round3"
      ? undefined
      : player.status === "locked"
        ? "locked"
        : scheduledPlayerId === id
          ? "current-scheduled-turn"
          : state.round3?.pending.includes(id)
            ? "awaiting-draw"
            : "already-drawn-this-pass";
    return {
      ...player,
      name: player.displayName,
      giftName: gift?.kind === "ordinary" ? gift.name : gift ? `Mystery Box ${gift.color}` : undefined,
      decidingNow: controls.decisionPlayerId === id,
      scheduledNow: scheduledPlayerId === id,
      drawWeight: weight?.weight,
      activeWaitMilliseconds: weight?.activeWaitMilliseconds,
      drawRank: ranks.get(id),
      passStatus: weight?.passStatus,
      drawStatus,
    };
  });
  const decision = state.round3?.turn?.decision;
  const pendingDefense = state.round3?.turn?.pendingDefense;
  const previews = new Map((decision?.legalTargets ?? []).map((preview) => [preview.target.giftId, preview]));
  const actorId = decision?.actorId ?? state.round2?.turn?.actorId;
  const gifts = (publicProjection.gifts as Array<Record<string, unknown>>).map((row) => {
    const id = row.id as string;
    const gift = state.gifts[id];
    const holder = row.holder as Record<string, unknown>;
    const heldByHostInRound2 = state.phase === "round2" && gift?.kind === "ordinary" && holder?.kind === "host";
    const heldByHostInRound3 = state.phase === "round3" && holder?.kind === "host";
    const stateLabel = heldByHostInRound2 ? "Unavailable" : heldByHostInRound3 ? "Available" : row.locked
      ? "Locked"
      : row.shielded
        ? "Shielded"
        : holder?.kind === "wrapped"
          ? "Wrapped"
          : gift?.kind === "box"
            ? "Always unlocked"
            : "Available";
    const preview = previews.get(id);
    const offer = pendingDefense?.targetGiftId === id ? pendingDefense : undefined;
    return {
      ...row,
      name: row.name ?? (gift?.kind === "ordinary" ? `Wrapped gift ${gift.wrappedNumber}` : undefined),
      holderId: holder?.playerId,
      holderName: holder?.name ?? (holder?.kind === "host" ? "Host" : "Unopened"),
      state: stateLabel,
      defensiveLockOdds: preview?.defensiveOfferProbability ?? offer?.defenseOdds,
      defensiveOfferPending: offer ? true : undefined,
      takeLockOdds: preview?.target.kind === "host" ? takeLockOddsForGift(state, id)
        : preview?.takeLockProbabilityIfSwapGoesThrough ?? offer?.takeLockProbabilityIfSwapGoesThrough,
      // Host-table gifts are publicly available throughout Round 3. The host
      // action controls still use the engine's legal target list, so actor-only
      // restrictions (for example, a Mystery Box not returning to the host)
      // do not turn the public gift directory into a false global status.
      unavailableReason: heldByHostInRound2 ? "Host gifts enter play in Round 3."
        : heldByHostInRound3 ? undefined
          : preview ? preview.unavailableReason : unavailableReason(state, id, actorId),
    };
  });
  const order = state.phase === "opening"
    ? state.opening?.order ?? []
    : state.phase === "round2"
      ? state.round2?.order ?? []
      : [];
  const cursor = state.phase === "opening"
    ? state.opening?.cursor ?? -1
    : state.phase === "round2"
      ? state.round2?.cursor ?? -1
      : -1;
  return {
    ...publicProjection,
    players,
    gifts,
    initiative: {
      order,
      index: cursor,
      scheduledPlayerId,
      nextScheduledPlayerId: order[cursor + 1],
    },
    prompt: state.phase === "lobby"
      ? "Waiting for the host to start Round 1."
      : controls.prompt,
    decisionPlayerId: controls.decisionPlayerId,
    scheduledPlayerId,
    joinUrl,
  };
}

export function hostSnapshot(
  state: GameState,
  asOf: string,
  extras: {
    joinUrl: string;
    recentEvents: Record<string, unknown>[];
    photoRevisions: unknown[];
  },
): Record<string, unknown> {
  const publicBoard = augmentPublic(state, asOf, extras.joinUrl);
  const controls = hostControls(state);
  const projection = getHostProjection(state, asOf);
  return {
    ...projection,
    game: {
      id: state.gameId,
      code: state.code,
      phase: state.phase,
      version: state.version,
      poolRevision: state.pool.revision,
      rosterFrozen: state.rosterFrozen,
      joinUrl: extras.joinUrl,
    },
    host: controls,
    publicBoard,
    joinUrl: extras.joinUrl,
    recentEvents: extras.recentEvents,
    photoRevisions: extras.photoRevisions,
  };
}

export function playerSnapshot(
  state: GameState,
  playerId: string,
  asOf: string,
  extras: { photoRevisions: unknown[]; feedbackOpen?: boolean; feedbackSubmitted: boolean; joinUrl: string },
): Record<string, unknown> {
  const projection = getPlayerProjection(state, playerId, asOf);
  const viewer = projection.viewer as Record<string, unknown>;
  const feedbackOpen = extras.feedbackOpen ?? (state.settlement?.revealed === true);
  const slots = state.pool.slotsByPlayer[playerId] ?? [];
  const photoRows = extras.photoRevisions as Array<{ kind?: string; subjectId?: string; present?: boolean }>;
  const heldGift = heldGiftForPhoto(state, playerId);
  const giftPhotoUpload = heldGift && !photoRows.some((photo) => photo.kind === "gift"
    && photo.subjectId === heldGift.id && photo.present)
    ? { giftId: heldGift.id, giftName: heldGift.name }
    : undefined;
  return {
    ...projection,
    game: {
      id: state.gameId,
      code: state.code,
      phase: state.phase,
      version: state.version,
      poolRevision: state.pool.revision,
      rosterFrozen: state.rosterFrozen,
      joinUrl: extras.joinUrl,
    },
    publicBoard: augmentPublic(state, asOf, extras.joinUrl),
    player: {
      ...viewer,
      playerId,
      giftId: giftOfPlayer(state, playerId),
      giftPhotoUpload,
      feedbackOpen,
      feedbackSubmitted: extras.feedbackSubmitted,
    },
    pool: {
      open: state.pool.status === "open",
      status: state.pool.status,
      revision: state.pool.revision,
      slots,
      leaderPlayerIds: (projection.pool as { favoritePlayerIds?: string[] } | undefined)?.favoritePlayerIds ?? [],
    },
    feedbackOpen,
    feedbackSubmitted: extras.feedbackSubmitted,
    photoRevisions: extras.photoRevisions,
    joinUrl: extras.joinUrl,
  };
}
