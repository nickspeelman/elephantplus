import type { GameState } from "../shared/domain";
import { getStoredCommand } from "./db";
import type { GameRow, PlayerRow } from "./types";
import { HttpError, removedSeatError } from "./types";

interface PickRow {
  slot_index: number;
  target_player_id: string | null;
  placed_at: string | null;
  priority_sequence: number | null;
  revision: number;
}

export interface PoolEditInput {
  row: GameRow;
  player: PlayerRow;
  slotIndex: number;
  targetPlayerId: string | null;
  commandId: string;
  fingerprint: string;
  sessionId: string;
  now: string;
}

async function readPick(
  db: D1Database,
  gameId: string,
  playerId: string,
  slotIndex: number,
): Promise<PickRow | null> {
  return db
    .prepare(
      `SELECT slot_index, target_player_id, placed_at, priority_sequence, revision
         FROM pool_picks WHERE game_id = ? AND player_id = ? AND slot_index = ?`,
    )
    .bind(gameId, playerId, slotIndex)
    .first<PickRow>();
}

function resultBody(pick: PickRow, poolRevision: number): Record<string, unknown> {
  return {
    saved: true,
    poolRevision,
    slot: {
      index: pick.slot_index,
      targetPlayerId: pick.target_player_id,
      placedAt: pick.placed_at,
      prioritySequence: pick.priority_sequence,
      revision: pick.revision,
    },
  };
}

export async function savePoolPick(
  db: D1Database,
  input: PoolEditInput,
  commit: (write: (deadline: number) => Promise<D1Result[]>) => Promise<D1Result[]>,
): Promise<Record<string, unknown>> {
  if (input.row.archived_at) {
    throw new HttpError(409, "This game was closed by the host.", "game_archived", {
      archivedAt: input.row.archived_at,
    });
  }
  if (!Number.isSafeInteger(input.slotIndex) || input.slotIndex < 0 || input.slotIndex >= input.player.pool_slot_count) {
    throw new HttpError(422, "That pool slot does not exist.", "invalid_pool_slot");
  }
  const state = JSON.parse(input.row.state_json) as GameState;
  const authoritativeSlot = state.pool.slotsByPlayer[input.player.id]
    ?.find((slot) => slot.index === input.slotIndex);
  if (!authoritativeSlot) {
    throw new HttpError(422, "That pool slot does not exist.", "invalid_pool_slot");
  }
  if (input.targetPlayerId === input.player.id) {
    throw new HttpError(422, "You cannot pick yourself.", "self_pool_pick");
  }
  const stored = await getStoredCommand(db, input.row.id, input.commandId);
  if (stored) {
    if (stored.request_fingerprint !== input.fingerprint) {
      throw new HttpError(409, "That command ID was already used for a different request.", "command_reused");
    }
    return JSON.parse(stored.result_json) as Record<string, unknown>;
  }

  if (!input.row.pool_open) throw new HttpError(409, "The zonk pool is closed.", "pool_closed");
  if (input.targetPlayerId) {
    const target = await db
      .prepare("SELECT status FROM players WHERE game_id = ? AND id = ?")
      .bind(input.row.id, input.targetPlayerId)
      .first<{ status: string }>();
    if (!target || target.status !== "trading") {
      throw new HttpError(422, "That player is no longer available in the zonk pool.", "pool_target_unavailable");
    }
    const duplicate = await db
      .prepare(
        `SELECT slot_index FROM pool_picks
          WHERE game_id = ? AND player_id = ? AND target_player_id = ? AND slot_index <> ?`,
      )
      .bind(input.row.id, input.player.id, input.targetPlayerId, input.slotIndex)
      .first<{ slot_index: number }>();
    if (duplicate) throw new HttpError(422, "Use a different player in each pool slot.", "duplicate_pool_target");
  }

  const existing = await readPick(db, input.row.id, input.player.id, input.slotIndex);
  if ((existing?.target_player_id ?? null) === input.targetPlayerId) {
    const pick: PickRow = existing ?? {
      slot_index: input.slotIndex,
      target_player_id: null,
      placed_at: null,
      priority_sequence: null,
      revision: 0,
    };
    const body = resultBody(pick, input.row.pool_revision);
    await db
      .prepare(
        `INSERT OR IGNORE INTO command_results
         (game_id, command_id, request_fingerprint, actor_role, actor_id, main_version,
          pool_revision, http_status, result_json, created_at)
         SELECT ?, ?, ?, 'player', ?, ?, ?, 200, ?, ?
          WHERE EXISTS (SELECT 1 FROM players WHERE game_id = ? AND id = ? AND status <> 'removed')`,
      )
      .bind(
        input.row.id,
        input.commandId,
        input.fingerprint,
        input.player.id,
        input.row.version,
        input.row.pool_revision,
        JSON.stringify(body),
        input.now,
        input.row.id,
        input.player.id,
      )
      .run();
    return body;
  }

  const targetPredicate = input.targetPlayerId
    ? `AND EXISTS (SELECT 1 FROM players target
                    WHERE target.game_id = games.id AND target.id = ?
                      AND target.status = 'trading')`
    : "";
  const update = db.prepare(
    `UPDATE games SET pool_revision = pool_revision + 1,
            ledger_sequence = ledger_sequence + 1,
            last_command_id = ?, last_command_fingerprint = ?, updated_at = ?
      WHERE id = ? AND archived_at IS NULL AND pool_open = 1
        AND EXISTS (SELECT 1 FROM players bettor WHERE bettor.game_id = games.id AND bettor.id = ? AND bettor.status <> 'removed')
        ${targetPredicate}
        AND NOT EXISTS (SELECT 1 FROM command_results receipt
                         WHERE receipt.game_id = games.id AND receipt.command_id = ?)
        AND unixepoch('subsec') * 1000 < ?`,
  );
  const updateBindings: unknown[] = [input.commandId, input.fingerprint, input.now, input.row.id, input.player.id];
  if (input.targetPlayerId) updateBindings.push(input.targetPlayerId);
  updateBindings.push(input.commandId);
  const pickMutation = db
    .prepare(
      `INSERT INTO pool_picks
       (game_id, player_id, slot_index, target_player_id, placed_at,
        priority_sequence, revision, updated_at)
       SELECT id, ?, ?, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE ledger_sequence END,
              ledger_sequence, ?
         FROM games WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?
           AND NOT EXISTS (SELECT 1 FROM command_results receipt
                            WHERE receipt.game_id = games.id AND receipt.command_id = ?)
       ON CONFLICT(game_id, player_id, slot_index) DO UPDATE SET
         target_player_id = excluded.target_player_id,
         placed_at = excluded.placed_at,
         priority_sequence = excluded.priority_sequence,
         revision = excluded.revision,
         updated_at = excluded.updated_at`,
    )
    .bind(
      input.player.id,
      input.slotIndex,
      input.targetPlayerId,
      input.targetPlayerId ? input.now : null,
      input.targetPlayerId,
      input.now,
      input.row.id,
      input.commandId,
      input.fingerprint,
      input.commandId,
    );
  const event = db
    .prepare(
      `INSERT OR IGNORE INTO events
       (id, game_id, sequence, timestamp, type, visibility, command_id, rules_version,
        phase, entered_by, affected_player_id, data_json, principal_json,
        affected_player_ids_json, affected_gift_ids_json, private_player_id)
       SELECT ?, id, ledger_sequence, ?, ?, 'player-private', ?,
              rules_version, phase, ?, ?,
              json_object('slotId', ?, 'bettorId', ?, 'slotIndex', ?,
                          'priorTargetPlayerId', ?,
                          'targetPlayerId', ?,
                          'placedAt', ?, 'prioritySequence',
                          CASE WHEN ? IS NULL THEN NULL ELSE ledger_sequence END,
                          'editSequence', ledger_sequence,
                          'poolRevision', pool_revision),
              ?, ?, '[]', ?
         FROM games WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?
           AND NOT EXISTS (SELECT 1 FROM command_results receipt
                            WHERE receipt.game_id = games.id AND receipt.command_id = ?)`,
    )
    .bind(
      `evt_${input.row.id}_${input.commandId}_1`,
      input.now,
      input.targetPlayerId ? "POOL_PICK_SET" : "POOL_PICK_CLEARED",
      input.commandId,
      input.sessionId,
      input.player.id,
      authoritativeSlot.id,
      input.player.id,
      input.slotIndex,
      existing?.target_player_id ?? null,
      input.targetPlayerId,
      input.targetPlayerId ? input.now : null,
      input.targetPlayerId,
      JSON.stringify({ role: "player", playerId: input.player.id }),
      JSON.stringify([...new Set([
        input.player.id,
        existing?.target_player_id,
        input.targetPlayerId,
      ].filter((id): id is string => Boolean(id)))]),
      input.player.id,
      input.row.id,
      input.commandId,
      input.fingerprint,
      input.commandId,
    );
  const commandResult = db
    .prepare(
      `INSERT OR IGNORE INTO command_results
       (game_id, command_id, request_fingerprint, actor_role, actor_id, main_version,
        pool_revision, http_status, result_json, created_at)
       SELECT id, ?, ?, 'player', ?, version, pool_revision, 200,
              json_object('saved', json('true'), 'poolRevision', pool_revision,
                'slot', json_object('index', ?, 'targetPlayerId', ?, 'placedAt', ?,
                  'prioritySequence', CASE WHEN ? IS NULL THEN NULL ELSE ledger_sequence END,
                  'revision', COALESCE((SELECT revision FROM pool_picks
                    WHERE game_id = id AND player_id = ? AND slot_index = ?), 1))), ?
         FROM games WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?`,
    )
    .bind(
      input.commandId,
      input.fingerprint,
      input.player.id,
      input.slotIndex,
      input.targetPlayerId,
      input.targetPlayerId ? input.now : null,
      input.targetPlayerId,
      input.player.id,
      input.slotIndex,
      input.now,
      input.row.id,
      input.commandId,
      input.fingerprint,
    );

  const favorites = db.prepare(
    `WITH tally AS (
       SELECT pick.target_player_id AS target, COUNT(*) AS votes
         FROM pool_picks pick JOIN players p ON p.game_id = pick.game_id AND p.id = pick.target_player_id
        WHERE pick.game_id = ? AND p.status = 'trading' GROUP BY pick.target_player_id
     ), leaders AS (
       SELECT json_group_array(target) AS ids FROM (
         SELECT target FROM tally WHERE votes = (SELECT MAX(votes) FROM tally) ORDER BY target
       )
     ) UPDATE games SET
       public_revision = public_revision + (pool_favorites_json <> (SELECT ids FROM leaders)),
       pool_favorites_json = (SELECT ids FROM leaders)
      WHERE id = ? AND last_command_id = ? AND last_command_fingerprint = ?
        AND NOT EXISTS (SELECT 1 FROM command_results receipt WHERE receipt.game_id = games.id AND receipt.command_id = ?)`,
  ).bind(input.row.id, input.row.id, input.commandId, input.fingerprint, input.commandId);

  try {
    const results = await commit(deadline => db.batch([
      update.bind(...updateBindings, deadline), pickMutation, favorites, event, commandResult,
    ]));
    if (Number(results[0]?.meta.changes ?? 0) !== 1) {
      const duplicate = await getStoredCommand(db, input.row.id, input.commandId);
      if (duplicate) {
        if (duplicate.request_fingerprint !== input.fingerprint) {
          throw new HttpError(409, "That command ID was already used for a different request.", "command_reused");
        }
        return JSON.parse(duplicate.result_json) as Record<string, unknown>;
      }
      const latest = await db.prepare("SELECT pool_open, archived_at FROM games WHERE id = ?")
        .bind(input.row.id)
        .first<{ pool_open: number; archived_at: string | null }>();
      if (latest?.archived_at) {
        throw new HttpError(409, "This game was closed by the host.", "game_archived", {
          archivedAt: latest.archived_at,
        });
      }
      if (!latest?.pool_open) throw new HttpError(409, "The zonk pool is closed.", "pool_closed");
      const bettor = await db.prepare("SELECT status FROM players WHERE game_id = ? AND id = ?")
        .bind(input.row.id, input.player.id).first<{ status: string }>();
      if (bettor?.status === "removed") throw removedSeatError();
      throw new HttpError(409, "The pool changed while you were saving. Refresh and try again.", "pool_conflict");
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/unique|constraint/iu.test(message)) {
      throw new HttpError(422, "Use a different player in each pool slot.", "duplicate_pool_target");
    }
    throw error;
  }
  const saved = await getStoredCommand(db, input.row.id, input.commandId);
  if (!saved) throw new HttpError(500, "The pool save could not be confirmed.", "pool_save_unconfirmed");
  return JSON.parse(saved.result_json) as Record<string, unknown>;
}
