import type { BoxColor, GameState, PlayerId, PoolSlot } from "../shared/domain";
import { initiativeWeight } from "./math";
import { giftOfPlayer, giftInHostSlot } from "./state";

function publicHolder(state: GameState, giftId: string): Record<string, unknown> {
  const holder = state.holderByGift[giftId]!;
  if (holder.kind === "player") {
    return {
      kind: "player",
      playerId: holder.playerId,
      name: state.players[holder.playerId]?.displayName,
      pronouns: state.players[holder.playerId]?.pronouns,
    };
  }
  return holder.kind === "host" ? { kind: "host", slotId: holder.slotId } : { kind: "wrapped" };
}

export function poolFavoritePlayerIds(state: GameState): PlayerId[] {
  if (state.pool.status !== "open") return [];
  const counts = new Map<PlayerId, number>();
  for (const slots of Object.values(state.pool.slotsByPlayer)) {
    for (const slot of slots) {
      if (slot.targetPlayerId && state.players[slot.targetPlayerId]?.status === "trading") {
        counts.set(slot.targetPlayerId, (counts.get(slot.targetPlayerId) ?? 0) + 1);
      }
    }
  }
  const maximum = Math.max(0, ...counts.values());
  if (maximum === 0) return [];
  return [...counts.entries()].filter(([, count]) => count === maximum).map(([id]) => id).sort();
}

export function getPublicProjection(state: GameState, asOf = new Date().toISOString()): Record<string, unknown> {
  const round3 = state.round3;
  const currentOdds = round3?.turn?.currentOdds ?? {};
  const eligible = round3?.pending.filter(id => state.players[id]?.status === "trading") ?? [];
  const weightRows = state.playerOrder.map(playerId => {
    const player = state.players[playerId]!;
    if (state.phase !== "round3" || player.status === "locked" || !round3) {
      return { playerId, status: player.status === "locked" ? "out-of-draw" : "not-started" };
    }
    const from = round3.lastDecisionAt[playerId] ?? round3.startedAt;
    return {
      playerId,
      weight: initiativeWeight(from, asOf, state.pauses),
      passStatus: round3.scheduledPlayerId === playerId
        ? "current-scheduled-turn"
        : eligible.includes(playerId)
          ? "awaiting-draw"
          : "eligible-again-next-pass",
      eligibleForNextDraw: eligible.includes(playerId),
    };
  });

  const players = state.playerOrder.map(playerId => {
    const player = state.players[playerId]!;
    const giftId = giftOfPlayer(state, playerId);
    return {
      id: player.id,
      displayName: player.displayName,
      pronouns: player.pronouns,
      tokens: state.phase === "round2" ? player.tokens : undefined,
      status: player.status,
      giftId,
      photoRevision: player.photoRevision,
      poolFavorite: poolFavoritePlayerIds(state).includes(playerId),
    };
  });
  const gifts = Object.values(state.gifts)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(gift => ({
      id: gift.id,
      kind: gift.kind,
      name: gift.kind === "ordinary" ? gift.name : `Mystery Box ${gift.color[0]!.toUpperCase()}${gift.color.slice(1)}`,
      color: gift.kind === "box" ? gift.color : undefined,
      holder: publicHolder(state, gift.id),
      photoRevision: gift.photoRevision,
      shielded: state.round2?.shieldGiftId === gift.id,
      lockOdds: gift.kind === "ordinary" && gift.lock && !gift.lock.locked
        ? (currentOdds[gift.id] ?? gift.lock.base)
        : undefined,
      locked: gift.kind === "ordinary" ? Boolean(gift.lock?.locked) : false,
      lockCause: gift.kind === "ordinary" ? gift.lock?.cause : undefined,
    }));

  const publicSettlement = state.settlement?.revealed
    ? {
        revealed: true,
        revealedAt: state.settlement.revealedAt,
        zonkColor: state.settlement.zonkColor,
        zonkHolder: state.settlement.zonkHolder ? structuredClone(state.settlement.zonkHolder) : undefined,
        poolWinnerId: state.settlement.poolWinnerId,
        noWinnerReason: state.settlement.noWinnerReason,
        chosenHostSlotId: state.settlement.chosenHostSlotId,
        prizeGiftId: state.settlement.prizeGiftId,
        fallbackDisposition: state.settlement.fallbackDisposition,
      }
    : state.settlement ? { revealed: false } : undefined;

  return {
    gameId: state.gameId,
    code: state.code,
    rulesVersion: state.rulesVersion,
    version: state.version,
    poolRevision: state.pool.revision,
    phase: state.phase,
    paused: Boolean(state.pausedAt),
    rosterFrozen: state.rosterFrozen,
    players,
    gifts,
    opening: state.opening ? {
      order: [...state.opening.order],
      cursor: state.opening.cursor,
      calledPlayerId: state.opening.called?.playerId,
    } : undefined,
    round2: state.round2 ? {
      order: [...state.round2.order],
      cursor: state.round2.cursor,
      scheduledPlayerId: state.round2.turn?.scheduledPlayerId,
      decidingPlayerId: state.round2.turn?.actorId,
      nextScheduledPlayerId: state.round2.order[state.round2.cursor + 1],
      shieldGiftId: state.round2.shieldGiftId,
    } : undefined,
    round3: round3 ? {
      cycle: round3.cycle,
      pendingCount: eligible.length,
      tradingCount: players.filter(player => player.status === "trading").length,
      scheduledPlayerId: round3.scheduledPlayerId,
      decidingPlayerId: round3.turn?.pendingDefense?.defenderId ?? round3.turn?.actorId,
      pendingDefense: round3.turn?.pendingDefense ? {
        defenderId: round3.turn.pendingDefense.defenderId,
        attackerId: round3.turn.pendingDefense.attackerId,
        targetGiftId: round3.turn.pendingDefense.targetGiftId,
        defenseOdds: round3.turn.pendingDefense.defenseOdds,
      } : undefined,
      weights: weightRows,
    } : undefined,
    pool: {
      status: state.pool.status,
      favoritePlayerIds: poolFavoritePlayerIds(state),
    },
    settlement: publicSettlement,
    asOf,
  };
}

export function getPlayerProjection(
  state: GameState,
  playerId: PlayerId,
  asOf = new Date().toISOString(),
): Record<string, unknown> {
  const player = state.players[playerId];
  if (!player) throw new Error("Unknown player.");
  const revealedBoxContents: Partial<Record<BoxColor, string>> = {};
  if (state.settlement?.revealed) {
    revealedBoxContents.red = state.boxContents.red;
    revealedBoxContents.blue = state.boxContents.blue;
  }
  const ownSlots: PoolSlot[] = structuredClone(state.pool.slotsByPlayer[playerId] ?? []);
  return {
    ...getPublicProjection(state, asOf),
    viewer: {
      playerId,
      giftId: giftOfPlayer(state, playerId),
      inspectedBoxColors: [...player.knownBoxes],
      revealedBoxContents,
      poolSlots: ownSlots,
    },
  };
}

export function getHostProjection(state: GameState, asOf = new Date().toISOString()): Record<string, unknown> {
  const openingPlayerId = state.opening?.called?.playerId ?? state.opening?.order[state.opening.cursor];
  const round2Decision = state.round2?.turn?.decision;
  const round3Turn = state.round3?.turn;
  const callOnId = round3Turn?.pendingDefense?.defenderId
    ?? round3Turn?.decision?.actorId
    ?? round2Decision?.actorId
    ?? openingPlayerId;
  const callOn = callOnId ? state.players[callOnId] : undefined;
  const hostPrompt = round3Turn?.pendingDefense
    ? {
        kind: "defense",
        callOnPlayerId: callOnId,
        callOnName: callOn?.displayName,
        callOnPronouns: callOn?.pronouns,
        scheduledPlayerId: round3Turn.scheduledPlayerId,
        decision: structuredClone(round3Turn.pendingDefense),
        choices: ["lock", "allow"],
      }
    : round3Turn?.decision
      ? {
          kind: "round3-decision",
          callOnPlayerId: callOnId,
          callOnName: callOn?.displayName,
          callOnPronouns: callOn?.pronouns,
          scheduledPlayerId: round3Turn.scheduledPlayerId,
          nextScheduledPlayerId: undefined,
          decision: structuredClone(round3Turn.decision),
        }
      : round2Decision
        ? {
            kind: "round2-decision",
            callOnPlayerId: callOnId,
            callOnName: callOn?.displayName,
            callOnPronouns: callOn?.pronouns,
            scheduledPlayerId: state.round2?.turn?.scheduledPlayerId,
            nextScheduledPlayerId: state.round2?.order[(state.round2?.cursor ?? 0) + 1],
            decision: structuredClone(round2Decision),
            tokens: callOn?.tokens,
          }
        : state.phase === "opening"
          ? {
              kind: "opening",
              callOnPlayerId: callOnId,
              callOnName: callOn?.displayName,
              callOnPronouns: callOn?.pronouns,
              called: Boolean(state.opening?.called),
              remainingWrappedGiftIds: Object.values(state.gifts)
                .filter(gift => gift.kind === "ordinary" && state.holderByGift[gift.id]?.kind === "wrapped")
                .map(gift => gift.id),
            }
          : undefined;
  return {
    ...getPublicProjection(state, asOf),
    hostPrompt,
    boxContents: state.settlement?.revealed ? structuredClone(state.boxContents) : undefined,
    hostSlots: {
      "host-a": giftInHostSlot(state, "host-a"),
      "host-b": giftInHostSlot(state, "host-b"),
    },
    ordinaryGiftAdmin: Object.values(state.gifts)
      .filter(gift => gift.kind === "ordinary")
      .map(gift => ({
        giftId: gift.id,
        round2: structuredClone(gift.round2),
        lock: gift.lock ? structuredClone(gift.lock) : undefined,
      })),
  };
}

