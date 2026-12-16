import type { EventDraft as EngineEvent, GameState, HostUndoFrame, PlayerState, PoolSlot } from "../shared/domain";
import { poolFavoritePlayerIds } from "../engine/projections";
import { reconcileRound2Ledger } from "./reconcile";
import type { AuthSession, GameRow, PhotoRevision, PlayerRow } from "./types";
import { HttpError } from "./types";

export interface StoredCommandResult {
  request_fingerprint: string;
  result_json: string;
  http_status: number;
}

export interface CommitActor {
  role: "host" | "player" | "system";
  id: string | null;
  sessionId: string;
}

export async function getGameById(db: D1Database, id: string): Promise<GameRow | null> {
  return db.prepare("SELECT * FROM games WHERE id = ?").bind(id).first<GameRow>();
}

export async function getGameByCode(db: D1Database, code: string): Promise<GameRow | null> {
  return db.prepare("SELECT * FROM games WHERE code = ? COLLATE NOCASE").bind(code.trim()).first<GameRow>();
}

export async function getPlayer(
  db: D1Database,
  gameId: string,
  playerId: string,
): Promise<PlayerRow | null> {
  return db
    .prepare("SELECT * FROM players WHERE game_id = ? AND id = ?")
    .bind(gameId, playerId)
    .first<PlayerRow>();
}

export async function getStoredCommand(
  db: D1Database,
  gameId: string,
  commandId: string,
): Promise<StoredCommandResult | null> {
  return db
    .prepare(
      "SELECT request_fingerprint, result_json, http_status FROM command_results WHERE game_id = ? AND command_id = ?",
    )
    .bind(gameId, commandId)
    .first<StoredCommandResult>();
}

interface PoolRow {
  player_id: string;
  slot_index: number;
  target_player_id: string | null;
  placed_at: string | null;
  priority_sequence: number | null;
  updated_at: string;
  revision: number;
}

export async function hydrateState(db: D1Database, row: GameRow): Promise<GameState> {
  const picks = await poolRows(db, row.id).all<PoolRow>();
  return stateWithPicks(row, picks.results);
}

function poolRows(db: D1Database, gameId: string): D1PreparedStatement {
  return db.prepare(
      `SELECT player_id, slot_index, target_player_id, placed_at, priority_sequence,
              updated_at, revision
         FROM pool_picks WHERE game_id = ? ORDER BY player_id, slot_index`,
  ).bind(gameId);
}

export function gameStateFromRow(row: GameRow): GameState {
  const state = JSON.parse(row.state_json) as GameState;
  state.version = row.version;
  state.pool.revision = row.pool_revision;
  state.pool.status = row.pool_open ? "open" : ["lobby", "opening", "round2"].includes(state.phase) ? "closed" : "frozen";
  return state;
}

function stateWithPicks(row: GameRow, picks: PoolRow[]): GameState {
  const state = gameStateFromRow(row);
  for (const playerId of state.playerOrder) {
    const count = state.players[playerId]?.poolSlotCount ?? 0;
    const persistedForPlayer = picks.filter((pick) => pick.player_id === playerId);
    // Pool slots do not exist until the engine creates them.  In particular,
    // hydrating lobby/opening state must not invent an empty player key: that
    // changes the authoritative checkpoint and makes event replay diverge.
    if (count === 0 && persistedForPlayer.length === 0) continue;
    const existing = new Map(
      (state.pool.slotsByPlayer[playerId] ?? []).map((slot) => [slot.index, slot]),
    );
    state.pool.slotsByPlayer[playerId] = Array.from({ length: count }, (_, index): PoolSlot => {
      const persisted = persistedForPlayer.find((pick) => pick.slot_index === index);
      const authoritative = existing.get(index);
      if (!authoritative) {
        throw new Error(`Pool slot ${playerId}:${index} is missing from authoritative state.`);
      }
      if (persisted) {
        return {
          ...authoritative,
          // Slot IDs are engine-issued opaque identifiers. A normalized D1
          // pick row overlays mutable fields but must retain the state ID.
          id: authoritative.id,
          index,
          bettorId: playerId,
          targetPlayerId: persisted.target_player_id ?? undefined,
          placedAt: persisted.placed_at ?? undefined,
          prioritySequence: persisted.priority_sequence ?? undefined,
          updatedAt: persisted.updated_at,
          editSequence: persisted.revision,
        };
      }
      return authoritative;
    });
  }
  state.pool.nextSequence = Math.max(
    state.pool.nextSequence,
    ...picks.map((pick) => pick.revision + 1),
  );
  return state;
}

type PhotoRow = { kind: "player" | "gift"; subject_id: string; revision: number; present: number };

function photoRows(db: D1Database, gameId: string): D1PreparedStatement {
  return db.prepare("SELECT kind, subject_id, revision, jpeg IS NOT NULL AS present FROM photos WHERE game_id = ? ORDER BY kind, subject_id").bind(gameId);
}

function mapPhotos(rows: PhotoRow[]): PhotoRevision[] {
  return rows.map(({ kind, subject_id, revision, present }) => ({ kind, subjectId: subject_id, revision, present: Boolean(present) }));
}

export async function photoRevisions(db: D1Database, gameId: string): Promise<PhotoRevision[]> {
  return mapPhotos((await photoRows(db, gameId).all<PhotoRow>()).results);
}

export async function readGameView(db: D1Database, gameId: string, includePrivatePicks: boolean) {
  const queries = [db.prepare("SELECT *, CAST(unixepoch('subsec') * 1000 AS INTEGER) AS observed_at_ms FROM games WHERE id = ?").bind(gameId), photoRows(db, gameId)];
  if (includePrivatePicks) queries.push(poolRows(db, gameId));
  const [game, photos, picks] = await db.batch(queries);
  const row = game!.results[0] as (GameRow & { observed_at_ms: number }) | undefined;
  if (!row) return null;
  const state = picks ? stateWithPicks(row, picks.results as PoolRow[]) : gameStateFromRow(row);
  return { row, state, photos: mapPhotos(photos!.results as PhotoRow[]), observedAtMs: row.observed_at_ms };
}

export async function poolLeaderIds(db: D1Database, gameId: string): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT p.target_player_id AS target, COUNT(*) AS votes
         FROM pool_picks p
         JOIN players target ON target.game_id = p.game_id AND target.id = p.target_player_id
        WHERE p.game_id = ? AND p.target_player_id IS NOT NULL AND target.status = 'trading'
        GROUP BY p.target_player_id ORDER BY votes DESC, target ASC`,
    )
    .bind(gameId)
    .all<{ target: string; votes: number }>();
  const maximum = rows.results[0]?.votes ?? 0;
  return maximum > 0 ? rows.results.filter((row) => row.votes === maximum).map((row) => row.target) : [];
}

export async function recentPublicEvents(
  db: D1Database,
  gameId: string,
  limit = 20,
): Promise<Record<string, unknown>[]> {
  const rows = await db
    .prepare(
      `SELECT id, sequence, timestamp, type, phase, cycle, scheduled_player_id,
              chain_id, decision_id, deciding_player_id, affected_player_id,
              affected_gift_id, data_json
         FROM events WHERE game_id = ? AND visibility = 'public'
        ORDER BY sequence DESC LIMIT ?`,
    )
    .bind(gameId, limit)
    .all<Record<string, unknown> & { data_json: string }>();
  return rows.results.reverse().map(({ data_json, ...row }) => ({ ...row, data: JSON.parse(data_json) }));
}

function heldGift(state: GameState, playerId: string): string | null {
  return Object.entries(state.holderByGift).find(
    ([, holder]) => holder.kind === "player" && holder.playerId === playerId,
  )?.[0] ?? null;
}

function playerStatus(player: PlayerState): string {
  return player.removedAt ? "removed" : player.status;
}

function playerMirrorChanged(previous: GameState, next: GameState, playerId: string): boolean {
  const before = previous.players[playerId];
  const after = next.players[playerId];
  return !before
    || before.displayName !== after?.displayName
    || before.normalizedName !== after?.normalizedName
    || before.removedAt !== after?.removedAt
    || before.status !== after?.status
    || before.tokens !== after?.tokens
    || before.poolSlotCount !== after?.poolSlotCount
    || heldGift(previous, playerId) !== heldGift(next, playerId);
}

function syncPlayerStatement(
  db: D1Database,
  state: GameState,
  playerId: string,
  gameId: string,
  commandId: string,
  fingerprint: string,
  now: string,
): D1PreparedStatement {
  const player = state.players[playerId]!;
  const seat = Object.keys(state.players).indexOf(playerId) + 1;
  return db
    .prepare(
      `INSERT INTO players
       (id, game_id, seat_number, display_name, canonical_name, pronouns, pseudonym,
        status, gift_id, tokens, pool_slot_count, session_generation, photo_revision,
        joined_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
              COALESCE((SELECT session_generation FROM players WHERE game_id = ? AND id = ?), 1),
              ?, ?, ?
         FROM games WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?
       ON CONFLICT(game_id, id) DO UPDATE SET
         display_name = excluded.display_name,
         canonical_name = excluded.canonical_name,
         pronouns = excluded.pronouns,
         status = excluded.status,
         gift_id = excluded.gift_id,
         tokens = excluded.tokens,
         pool_slot_count = excluded.pool_slot_count,
         photo_revision = MAX(players.photo_revision, excluded.photo_revision),
         updated_at = excluded.updated_at`,
    )
    .bind(
      player.id,
      gameId,
      seat,
      player.displayName,
      player.removedAt ? `\u0000removed:${player.id}` : player.normalizedName,
      player.pronouns,
      player.pseudonym,
      playerStatus(player),
      heldGift(state, playerId),
      player.tokens,
      player.poolSlotCount,
      gameId,
      playerId,
      player.photoRevision,
      player.joinedAt,
      now,
      gameId,
      commandId,
      fingerprint,
    );
}

function eventStatement(
  db: D1Database,
  row: GameRow,
  event: EngineEvent,
  commandId: string,
  fingerprint: string,
  actor: CommitActor,
  eventCount: number,
  index: number,
): D1PreparedStatement {
  const eventId = `evt_${row.id}_${commandId}_${index + 1}`;
  return db
    .prepare(
      `INSERT OR IGNORE INTO events
       (id, game_id, sequence, timestamp, type, visibility, command_id, rules_version,
        phase, cycle, scheduled_player_id, chain_id, decision_id, deciding_player_id,
        entered_by, affected_player_id, affected_gift_id, causation_event_id, data_json,
        principal_json, affected_player_ids_json, affected_gift_ids_json, private_player_id)
       SELECT ?, id, ledger_sequence - ? + ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         FROM games WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?`,
    )
    .bind(
      eventId,
      eventCount,
      index + 1,
      event.at,
      event.type,
      event.visibility,
      commandId,
      row.rules_version,
      event.phase,
      event.cycle ?? null,
      event.scheduledPlayerId ?? null,
      event.chainId ?? null,
      event.decisionId ?? null,
      event.decidingPlayerId ?? null,
      actor.sessionId,
      event.affectedPlayerIds?.[0] ?? null,
      event.affectedGiftIds?.[0] ?? null,
      event.causationId ?? null,
      JSON.stringify(event.data),
      JSON.stringify(event.principal),
      JSON.stringify(event.affectedPlayerIds ?? []),
      JSON.stringify(event.affectedGiftIds ?? []),
      event.privatePlayerId ?? null,
      row.id,
      commandId,
      fingerprint,
    );
}

export interface CommitMainOptions {
  row: GameRow;
  previousState: GameState;
  state: GameState;
  events: EngineEvent[];
  commandId: string;
  fingerprint: string;
  actor: CommitActor;
  response: unknown;
  now: string;
  extraStatements?: D1PreparedStatement[];
  undoFrame?: HostUndoFrame;
  deadline: number;
}

export async function commitMainMutation(db: D1Database, options: CommitMainOptions): Promise<boolean> {
  await reconcileRound2Ledger(db, options.state, options.events, options.row.ledger_sequence);
  const poolIsOpen = options.state.pool.status === "open";
  const enginePoolDelta = Math.max(0, options.state.pool.revision - options.row.pool_revision);
  const poolBump = enginePoolDelta;
  const allEvents = [...options.events];
  if (allEvents.length === 0) {
    allEvents.push({
      type: "STATE_COMMITTED",
      at: options.now,
      visibility: "host",
      commandId: options.commandId,
      phase: options.state.phase,
      principal: { role: options.actor.role, playerId: options.actor.id ?? undefined },
      data: { version: options.state.version },
    });
  }
  const eventCount = allEvents.length;
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE games SET state_json = ?, phase = ?, roster_frozen = ?,
                version = version + 1, pool_revision = pool_revision + ?,
                public_revision = public_revision + 1, pool_favorites_json = ?,
                ledger_sequence = ledger_sequence + ?, pool_open = ?, reveal_public = ?,
                last_command_id = ?, last_command_fingerprint = ?, host_undo_json = ?, updated_at = ?
          WHERE id = ? AND version = ? AND ledger_sequence = ? AND public_revision = ?
            AND unixepoch('subsec') * 1000 < ?`,
      )
      .bind(
        JSON.stringify(options.state),
        options.state.phase,
        options.state.rosterFrozen ? 1 : 0,
        poolBump,
        JSON.stringify(poolFavoritePlayerIds(options.state)),
        eventCount,
        poolIsOpen ? 1 : 0,
        options.state.settlement?.revealed ? 1 : 0,
        options.commandId,
        options.fingerprint,
        options.undoFrame ? JSON.stringify(options.undoFrame) : null,
        options.now,
        options.row.id,
        options.row.version,
        options.row.ledger_sequence,
        options.row.public_revision,
        options.deadline,
      ),
    ...allEvents.map((event, index) =>
      eventStatement(db, options.row, event, options.commandId, options.fingerprint, options.actor, eventCount, index)),
    ...Object.keys(options.state.players).filter((playerId) =>
      playerMirrorChanged(options.previousState, options.state, playerId)).map((playerId) =>
      syncPlayerStatement(db, options.state, playerId, options.row.id, options.commandId, options.fingerprint, options.now)),
  ];
  for (const player of Object.values(options.state.players)) {
    if (!player.removedAt || options.previousState.players[player.id]?.removedAt) continue;
    const currentCommand = "EXISTS (SELECT 1 FROM games WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?)";
    const bindings = [options.now, options.row.id, player.id, options.row.id, options.commandId, options.fingerprint];
    statements.push(
      db.prepare(`UPDATE auth_sessions SET revoked_at = ? WHERE game_id = ? AND player_id = ? AND role = 'player' AND revoked_at IS NULL AND ${currentCommand}`).bind(...bindings),
      db.prepare(`UPDATE recovery_tokens SET revoked_at = ? WHERE game_id = ? AND player_id = ? AND consumed_at IS NULL AND revoked_at IS NULL AND ${currentCommand}`).bind(...bindings),
    );
  }
  const nextSlots = new Map(Object.values(options.state.pool.slotsByPlayer).flat()
    .map((slot) => [slot.id, slot]));
  const changedSlots = Object.values(options.previousState.pool.slotsByPlayer).flat()
    .flatMap((before) => {
      const after = nextSlots.get(before.id);
      return after && before.targetPlayerId !== after.targetPlayerId ? [{ before, after }] : [];
    });
  for (const { before, after } of changedSlots) {
    statements.push(
      db
        .prepare(
          `UPDATE pool_picks
              SET target_player_id = ?, placed_at = ?, priority_sequence = ?,
                  revision = ?, updated_at = ?
            WHERE game_id = ? AND player_id = ? AND slot_index = ?
              AND EXISTS (SELECT 1 FROM games WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?)`,
        )
        .bind(
          after.targetPlayerId ?? null,
          after.placedAt ?? null,
          after.prioritySequence ?? null,
          after.editSequence ?? before.editSequence ?? options.row.ledger_sequence + 1,
          after.updatedAt ?? options.now,
          options.row.id,
          before.bettorId,
          before.index,
          options.row.id,
          options.commandId,
          options.fingerprint,
        ),
    );
  }
  statements.push(...(options.extraStatements ?? []));
  statements.push(
    db
      .prepare(
        `INSERT OR IGNORE INTO command_results
         (game_id, command_id, request_fingerprint, actor_role, actor_id, main_version,
          pool_revision, http_status, result_json, created_at)
         SELECT id, ?, ?, ?, ?, version, pool_revision, 200, ?, ?
           FROM games WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?`,
      )
      .bind(
        options.commandId,
        options.fingerprint,
        options.actor.role,
        options.actor.id,
        JSON.stringify(options.response),
        options.now,
        options.row.id,
        options.commandId,
        options.fingerprint,
      ),
  );
  const results = await db.batch(statements);
  return Number(results[0]?.meta.changes ?? 0) === 1;
}

export function conditionalSessionInsert(
  db: D1Database,
  gameId: string,
  commandId: string,
  fingerprint: string,
  values: {
    id: string;
    tokenDigest: string;
    role: "player";
    playerId: string;
    generation: number;
    csrf: string;
    csrfDigest: string;
    createdAt: string;
    expiresAt: string;
  },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO auth_sessions
       (id, token_digest, role, game_id, player_id, session_generation, csrf_token, csrf_digest,
        created_at, expires_at, last_seen_at, revoked_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL
         FROM games WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?`,
    )
    .bind(
      values.id,
      values.tokenDigest,
      values.role,
      gameId,
      values.playerId,
      values.generation,
      values.csrf,
      values.csrfDigest,
      values.createdAt,
      values.expiresAt,
      values.createdAt,
      gameId,
      commandId,
      fingerprint,
    );
}

export function assertSessionGame(session: AuthSession, gameId: string): void {
  if (session.role === "player" && session.gameId !== gameId) {
    throw new HttpError(403, "This seat belongs to a different game.", "wrong_game");
  }
}

export async function insertNewGame(
  db: D1Database,
  input: {
    state: GameState;
    events: EngineEvent[];
    commandId: string;
    fingerprint: string;
    actor: CommitActor;
    response: unknown;
    rngSeed: string;
    config: unknown;
    now: string;
  },
): Promise<void> {
  const gameId = input.state.gameId;
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO games
         (id, code, rules_version, config_json, state_json, phase, roster_frozen,
          version, pool_revision, ledger_sequence, pool_open, reveal_public,
          last_command_id, last_command_fingerprint, rng_seed, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        gameId,
        input.state.code,
        input.state.rulesVersion,
        JSON.stringify(input.config),
        JSON.stringify(input.state),
        input.state.phase,
        input.state.rosterFrozen ? 1 : 0,
        input.state.version,
        input.state.pool.revision,
        input.events.length,
        input.state.pool.status === "open" ? 1 : 0,
        input.state.settlement?.revealed ? 1 : 0,
        input.commandId,
        input.fingerprint,
        input.rngSeed,
        input.now,
        input.now,
      ),
  ];
  input.events.forEach((event, index) => {
    statements.push(
      db
        .prepare(
          `INSERT INTO events
           (id, game_id, sequence, timestamp, type, visibility, command_id, rules_version,
            phase, cycle, scheduled_player_id, chain_id, decision_id, deciding_player_id,
            entered_by, affected_player_id, affected_gift_id, causation_event_id, data_json,
            principal_json, affected_player_ids_json, affected_gift_ids_json, private_player_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          `evt_${gameId}_${input.commandId}_${index + 1}`,
          gameId,
          index + 1,
          event.at,
          event.type,
          event.visibility,
          input.commandId,
          input.state.rulesVersion,
          event.phase,
          event.cycle ?? null,
          event.scheduledPlayerId ?? null,
          event.chainId ?? null,
          event.decisionId ?? null,
          event.decidingPlayerId ?? null,
          input.actor.sessionId,
          event.affectedPlayerIds?.[0] ?? null,
          event.affectedGiftIds?.[0] ?? null,
          event.causationId ?? null,
          JSON.stringify(event.data),
          JSON.stringify(event.principal),
          JSON.stringify(event.affectedPlayerIds ?? []),
          JSON.stringify(event.affectedGiftIds ?? []),
          event.privatePlayerId ?? null,
        ),
    );
  });
  statements.push(
    db
      .prepare(
        `INSERT INTO command_results
         (game_id, command_id, request_fingerprint, actor_role, actor_id, main_version,
          pool_revision, http_status, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 200, ?, ?)`,
      )
      .bind(
        gameId,
        input.commandId,
        input.fingerprint,
        input.actor.role,
        input.actor.id,
        input.state.version,
        input.state.pool.revision,
        JSON.stringify(input.response),
        input.now,
      ),
  );
  await db.batch(statements);
}

export interface ArchiveAndCreateOptions {
  archivedRow: GameRow;
  state: GameState;
  events: EngineEvent[];
  commandId: string;
  fingerprint: string;
  actor: CommitActor;
  response: unknown;
  rngSeed: string;
  config: unknown;
  now: string;
  deadline: number;
}

/**
 * Archives one game and creates its replacement in a single D1 transaction.
 * The engine state and phase of the archived game are deliberately untouched:
 * archiving is an operational terminal marker, not a fabricated settlement.
 */
export async function archiveAndCreateGame(
  db: D1Database,
  input: ArchiveAndCreateOptions,
): Promise<boolean> {
  const old = input.archivedRow;
  const newGameId = input.state.gameId;
  const statements: D1PreparedStatement[] = [
    db.prepare(
      `UPDATE games
          SET archived_at = ?, replacement_game_id = ?, roster_frozen = 1,
              pool_open = 0, ledger_sequence = ledger_sequence + 1,
              public_revision = public_revision + 1, pool_favorites_json = '[]',
              last_command_id = ?, last_command_fingerprint = ?, host_undo_json = NULL, updated_at = ?
        WHERE id = ? AND archived_at IS NULL AND version = ? AND ledger_sequence = ? AND public_revision = ?
          AND unixepoch('subsec') * 1000 < ?`,
    ).bind(
      input.now,
      newGameId,
      input.commandId,
      input.fingerprint,
      input.now,
      old.id,
      old.version,
      old.ledger_sequence,
      old.public_revision,
      input.deadline,
    ),
    db.prepare(
      `UPDATE recovery_tokens SET revoked_at = ?
        WHERE game_id = ? AND consumed_at IS NULL AND revoked_at IS NULL
          AND EXISTS (SELECT 1 FROM games
                       WHERE id = ? AND last_command_id = ?
                         AND last_command_fingerprint = ? AND archived_at = ?)`,
    ).bind(input.now, old.id, old.id, input.commandId, input.fingerprint, input.now),
    db.prepare(
      `INSERT INTO events
       (id, game_id, sequence, timestamp, type, visibility, command_id, rules_version,
        phase, cycle, scheduled_player_id, chain_id, decision_id, deciding_player_id,
        entered_by, affected_player_id, affected_gift_id, causation_event_id, data_json,
        principal_json, affected_player_ids_json, affected_gift_ids_json, private_player_id)
       SELECT ?, id, ledger_sequence, ?, 'GAME_ARCHIVED', 'public', ?, rules_version,
              phase, NULL, NULL, NULL, NULL, NULL, ?, NULL, NULL, NULL,
              json_object('archivedAt', ?, 'reason', 'host-opened-new-game'),
              json_object('role', 'host'), '[]', '[]', NULL
         FROM games WHERE id = ? AND last_command_id = ?
           AND last_command_fingerprint = ? AND archived_at = ?`,
    ).bind(
      `evt_${old.id}_${input.commandId}_1`,
      input.now,
      input.commandId,
      input.actor.sessionId,
      input.now,
      old.id,
      input.commandId,
      input.fingerprint,
      input.now,
    ),
    db.prepare(
      `INSERT INTO games
       (id, code, rules_version, config_json, state_json, phase, roster_frozen,
        version, pool_revision, ledger_sequence, pool_open, reveal_public,
        last_command_id, last_command_fingerprint, rng_seed, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         FROM games WHERE id = ? AND last_command_id = ?
           AND last_command_fingerprint = ? AND archived_at = ?
           AND replacement_game_id = ?`,
    ).bind(
      newGameId,
      input.state.code,
      input.state.rulesVersion,
      JSON.stringify(input.config),
      JSON.stringify(input.state),
      input.state.phase,
      input.state.rosterFrozen ? 1 : 0,
      input.state.version,
      input.state.pool.revision,
      input.events.length,
      input.state.pool.status === "open" ? 1 : 0,
      input.state.settlement?.revealed ? 1 : 0,
      input.commandId,
      input.fingerprint,
      input.rngSeed,
      input.now,
      input.now,
      old.id,
      input.commandId,
      input.fingerprint,
      input.now,
      newGameId,
    ),
  ];
  input.events.forEach((event, index) => {
    statements.push(
      db.prepare(
        `INSERT INTO events
         (id, game_id, sequence, timestamp, type, visibility, command_id, rules_version,
          phase, cycle, scheduled_player_id, chain_id, decision_id, deciding_player_id,
          entered_by, affected_player_id, affected_gift_id, causation_event_id, data_json,
          principal_json, affected_player_ids_json, affected_gift_ids_json, private_player_id)
         SELECT ?, id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           FROM games WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?`,
      ).bind(
        `evt_${newGameId}_${input.commandId}_${index + 1}`,
        index + 1,
        event.at,
        event.type,
        event.visibility,
        input.commandId,
        input.state.rulesVersion,
        event.phase,
        event.cycle ?? null,
        event.scheduledPlayerId ?? null,
        event.chainId ?? null,
        event.decisionId ?? null,
        event.decidingPlayerId ?? null,
        input.actor.sessionId,
        event.affectedPlayerIds?.[0] ?? null,
        event.affectedGiftIds?.[0] ?? null,
        event.causationId ?? null,
        JSON.stringify(event.data),
        JSON.stringify(event.principal),
        JSON.stringify(event.affectedPlayerIds ?? []),
        JSON.stringify(event.affectedGiftIds ?? []),
        event.privatePlayerId ?? null,
        newGameId,
        input.commandId,
        input.fingerprint,
      ),
    );
  });
  statements.push(
    db.prepare(
      `INSERT INTO command_results
       (game_id, command_id, request_fingerprint, actor_role, actor_id, main_version,
        pool_revision, http_status, result_json, created_at)
       SELECT id, ?, ?, 'host', NULL, version, pool_revision, 201, ?, ?
         FROM games WHERE id = ? AND last_command_id = ?
           AND last_command_fingerprint = ? AND archived_at = ?`,
    ).bind(
      input.commandId,
      input.fingerprint,
      JSON.stringify(input.response),
      input.now,
      old.id,
      input.commandId,
      input.fingerprint,
      input.now,
    ),
  );
  const results = await db.batch(statements);
  return Number(results[0]?.meta.changes ?? 0) === 1;
}
