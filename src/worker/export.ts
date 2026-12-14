import { buildReplayProjection, buildSecretReplayProjection } from "../engine/state";
import { deriveGameAnalytics } from "./analytics";
import { getGameById, hydrateState } from "./db";
import { replayPool } from "./replay";
import { HttpError } from "./types";

interface EventRow {
  id: string;
  sequence: number;
  timestamp: string;
  type: string;
  visibility: string;
  command_id: string;
  rules_version: string;
  phase: string;
  cycle: number | null;
  scheduled_player_id: string | null;
  chain_id: string | null;
  decision_id: string | null;
  deciding_player_id: string | null;
  entered_by: string;
  affected_player_id: string | null;
  affected_gift_id: string | null;
  causation_event_id: string | null;
  data_json: string;
  principal_json: string | null;
  affected_player_ids_json: string | null;
  affected_gift_ids_json: string | null;
  private_player_id: string | null;
}

function scrubIdentity(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubIdentity);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => ![
          "displayName", "normalizedName", "pronouns", "photoRevision", "photoData", "photoUrl", "thumbnailUrl",
        ].includes(key))
        .map(([key, item]) => [key, scrubIdentity(item)]),
    );
  }
  return value;
}

function occupiedPoolRows(slotsByPlayer: Record<string, Array<Record<string, unknown>>>): string[] {
  return Object.entries(slotsByPlayer).flatMap(([bettorId, slots]) => slots
    .filter((slot) => typeof slot.targetPlayerId === "string")
    .map((slot) => `${bettorId}:${slot.index}:${slot.targetPlayerId}:${slot.prioritySequence ?? ""}`))
    .sort();
}

function aliasRemovedHostSlots(value: unknown, aliases: Map<string, string>): unknown {
  if (typeof value === "string") return aliases.get(value) ?? value;
  if (Array.isArray(value)) return value.map(item => aliasRemovedHostSlots(item, aliases));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [aliases.get(key) ?? key, aliasRemovedHostSlots(item, aliases)]));
  }
  return value;
}

export async function buildGameExport(db: D1Database, gameId: string): Promise<Record<string, unknown>> {
  const row = await getGameById(db, gameId);
  if (!row) throw new HttpError(404, "Game not found.", "game_not_found");
  const state = await hydrateState(db, row);
  const sessions = await db
    .prepare(
      `SELECT id, role, player_id FROM auth_sessions
        WHERE game_id = ? OR role = 'host'`,
    )
    .bind(gameId)
    .all<{ id: string; role: "host" | "player"; player_id: string | null }>();
  const principalBySession = new Map(sessions.results.map((session) => [session.id, {
    role: session.role,
    playerId: session.player_id ?? undefined,
  }]));
  const eventRows = await db
    .prepare("SELECT * FROM events WHERE game_id = ? ORDER BY sequence")
    .bind(gameId)
    .all<EventRow>();
  const events = eventRows.results.map((event) => {
    const affectedPlayerIds = event.affected_player_ids_json
      ? JSON.parse(event.affected_player_ids_json) as string[]
      : event.affected_player_id ? [event.affected_player_id] : [];
    const affectedGiftIds = event.affected_gift_ids_json
      ? JSON.parse(event.affected_gift_ids_json) as string[]
      : event.affected_gift_id ? [event.affected_gift_id] : [];
    const principal = event.principal_json
      ? JSON.parse(event.principal_json) as Record<string, unknown>
      : principalBySession.get(event.entered_by) ?? { role: "system" };
    return {
      eventId: event.id,
      sessionSequence: event.sequence,
      timestamp: event.timestamp,
      type: event.type,
      visibility: event.visibility,
      commandId: event.command_id,
      rulesVersion: event.rules_version,
      phase: event.phase,
      cycle: event.cycle,
      scheduledPlayerId: event.scheduled_player_id,
      chainId: event.chain_id,
      decisionId: event.decision_id,
      decidingPlayerId: event.deciding_player_id,
      principal,
      enteredBy: principalBySession.get(event.entered_by) ?? { role: "system" },
      affectedPlayerId: event.affected_player_id,
      affectedPlayerIds,
      affectedGiftId: event.affected_gift_id,
      affectedGiftIds,
      privatePlayerId: event.private_player_id,
      causationEventId: event.causation_event_id,
      data: scrubIdentity(JSON.parse(event.data_json)),
    };
  });
  const feedback = await db
    .prepare(
      "SELECT player_id, survey_version, answers_json, submitted_at FROM feedback WHERE game_id = ? ORDER BY submitted_at",
    )
    .bind(gameId)
    .all<{ player_id: string; survey_version: string; answers_json: string; submitted_at: string }>();
  const analytics = deriveGameAnalytics(events, state);
  const historicalSeats = Object.values(state.players);
  const playerLookup = historicalSeats.map((player, index) => ({
    playerId: player.id,
    pseudonym: player.pseudonym,
    seatNumber: index + 1,
  }));
  const hostSlotAliases = new Map(historicalSeats.filter(player => player.removedAt).map(player => [
    `host-removed-${player.id}`,
    `host-removed-${player.pseudonym}`,
  ]));
  const giftLookup = Object.values(state.gifts).map((gift, index) => ({
    giftId: gift.id,
    pseudonym: `G${String(index + 1).padStart(2, "0")}`,
    kind: gift.kind,
    name: gift.kind === "ordinary" ? gift.name : undefined,
    color: gift.kind === "box" ? gift.color : undefined,
  }));
  const pseudonymousState = structuredClone(state) as unknown as Record<string, unknown>;
  const exportedPlayers = pseudonymousState.players as Record<string, Record<string, unknown>>;
  for (const player of Object.values(exportedPlayers)) {
    player.displayName = player.pseudonym;
    delete player.normalizedName;
    delete player.pronouns;
    delete player.photoRevision;
  }
  const exportedGifts = pseudonymousState.gifts as Record<string, Record<string, unknown>>;
  for (const gift of Object.values(exportedGifts)) delete gift.photoRevision;
  const replayedPoolSlots = replayPool(events);
  const finalPoolSlots = Object.fromEntries(Object.entries(state.pool.slotsByPlayer).map(([playerId, slots]) => [
    playerId,
    slots.map((slot) => ({
      index: slot.index,
      bettorId: slot.bettorId,
      targetPlayerId: slot.targetPlayerId,
      placedAt: slot.placedAt,
      prioritySequence: slot.prioritySequence,
    })),
  ]));
  const poolReplayMatches = JSON.stringify(occupiedPoolRows(replayedPoolSlots))
    === JSON.stringify(occupiedPoolRows(finalPoolSlots));
  const output: Record<string, unknown> = {
    exportVersion: 1,
    generatedAt: new Date().toISOString(),
    game: {
      id: state.gameId,
      code: state.code,
      rulesVersion: state.rulesVersion,
      schemaVersion: state.schemaVersion,
      phase: state.phase,
      archivedAt: row.archived_at ?? undefined,
      createdAt: state.createdAt,
      finalMainVersion: row.version,
      finalPoolRevision: row.pool_revision,
      finalLedgerSequence: row.ledger_sequence,
      config: JSON.parse(row.config_json),
    },
    lookup: { players: playerLookup, gifts: giftLookup },
    events,
    finalState: pseudonymousState,
    replayProjection: buildReplayProjection(state),
    secretReplayProjection: buildSecretReplayProjection(state),
    replayVerification: {
      poolMatches: poolReplayMatches,
      replayedPoolSlots,
    },
    settlement: state.settlement,
    feedback: feedback.results.map((entry) => ({
      playerId: entry.player_id,
      surveyVersion: entry.survey_version,
      answers: JSON.parse(entry.answers_json) as unknown,
      submittedAt: entry.submitted_at,
    })),
    derived: {
      eventCount: events.length,
      ...analytics,
      round2Counts: Object.fromEntries(Object.values(state.gifts)
        .filter((gift) => gift.kind === "ordinary")
        .map((gift) => [gift.id, gift.round2])),
    },
  };
  return hostSlotAliases.size ? aliasRemovedHostSlots(output, hostSlotAliases) as typeof output : output;
}
