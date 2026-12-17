import { giftOfPlayer } from "../engine/state";
import type { GameState, OrdinaryGiftState } from "../shared/domain";
import { hasGifHeader, PROFILE_GIF_MIME } from "../shared/profile-gif";
import { sanitizeProfileGif } from "./gif";
import { sanitizeJpeg } from "./jpeg";
import { HttpError, removedSeatError } from "./types";

export type PhotoKind = "player" | "gift";
export type PhotoContentType = "image/jpeg" | typeof PROFILE_GIF_MIME;

export function heldGiftForPhoto(state: GameState, playerId: string): OrdinaryGiftState | undefined {
  const id = giftOfPlayer(state, playerId);
  const gift = id ? state.gifts[id] : undefined;
  return gift?.kind === "ordinary" && gift.revealedAt ? gift : undefined;
}

interface StoredPhotoRow {
  revision: number;
  // D1 converts a selected BLOB to a JavaScript number[], even when it was
  // originally bound as an ArrayBuffer. Local adapters may return a buffer or
  // view, so normalize every supported representation at this boundary.
  // The existing D1 column is named after the first photo format. It also
  // stores sanitized profile GIFs, whose MIME type is read from the header.
  jpeg: unknown;
  width: number | null;
  height: number | null;
  updated_at: string;
}

export interface PhotoRow extends Omit<StoredPhotoRow, "jpeg"> {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: PhotoContentType;
}

export function normalizePhotoBlob(value: unknown, kind: PhotoKind): Pick<PhotoRow, "bytes" | "contentType"> {
  let bytes: Uint8Array<ArrayBuffer>;
  if (value instanceof ArrayBuffer) {
    bytes = new Uint8Array(value);
  } else if (ArrayBuffer.isView(value)) {
    bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  } else if (Array.isArray(value)) {
    bytes = new Uint8Array(value.length);
    for (let index = 0; index < value.length; index += 1) {
      const byte = value[index];
      if (!Number.isInteger(byte) || byte < 0 || byte > 255) {
        throw new HttpError(500, "The stored photo could not be decoded.", "photo_corrupt");
      }
      bytes[index] = byte;
    }
  } else {
    throw new HttpError(500, "The stored photo could not be decoded.", "photo_corrupt");
  }
  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) {
    return { bytes, contentType: "image/jpeg" };
  }
  if (kind === "player" && bytes.byteLength > 13 && hasGifHeader(bytes) && bytes.at(-1) === 0x3b) {
    return { bytes, contentType: PROFILE_GIF_MIME };
  }
  throw new HttpError(500, "The stored photo format is invalid.", "photo_corrupt");
}

async function photoWriteError(db: D1Database, gameId: string, playerId: string, message: string): Promise<HttpError> {
  const row = await db.prepare(
    `SELECT games.archived_at, players.status FROM games LEFT JOIN players ON players.game_id = games.id AND players.id = ? WHERE games.id = ?`,
  ).bind(playerId, gameId).first<{ archived_at: string | null; status: string | null }>();
  if (row?.archived_at) {
    return new HttpError(409, "This game was closed by the host.", "game_archived", { archivedAt: row.archived_at });
  }
  if (row?.status === "removed") return removedSeatError();
  return new HttpError(500, message, "photo_unconfirmed");
}

export async function storePhoto(
  db: D1Database,
  gameId: string,
  kind: PhotoKind,
  subjectId: string,
  uploaderPlayerId: string,
  source: ArrayBuffer,
  now: string,
  contentType: PhotoContentType = "image/jpeg",
  deadline = Number.MAX_SAFE_INTEGER,
): Promise<{ revision: number; width: number; height: number }> {
  const input = new Uint8Array(source);
  const sanitized = kind === "player" && contentType === PROFILE_GIF_MIME ? sanitizeProfileGif(input) : sanitizeJpeg(input);
  const row = await db
    .prepare(
      `INSERT INTO photos
       (game_id, kind, subject_id, uploader_player_id, revision, jpeg, width, height, updated_at)
       SELECT id, ?, ?, ?, 1, ?, ?, ?, ? FROM games
        WHERE id = ? AND archived_at IS NULL AND unixepoch('subsec') * 1000 < ?
          AND EXISTS (SELECT 1 FROM players WHERE game_id = games.id AND id = ? AND status <> 'removed')
       ON CONFLICT(game_id, kind, subject_id) DO UPDATE SET
         uploader_player_id = excluded.uploader_player_id,
         revision = photos.revision + 1,
         jpeg = excluded.jpeg,
         width = excluded.width,
         height = excluded.height,
         updated_at = excluded.updated_at
       RETURNING revision`,
    )
    .bind(
      kind,
      subjectId,
      uploaderPlayerId,
      sanitized.bytes.buffer,
      sanitized.width,
      sanitized.height,
      now,
      gameId,
      deadline,
      uploaderPlayerId,
    )
    .first<{ revision: number }>();
  if (!row) {
    throw await photoWriteError(db, gameId, uploaderPlayerId, "The photo could not be stored.");
  }
  if (kind === "player") {
    await db
      .prepare("UPDATE players SET photo_revision = MAX(photo_revision, ?), updated_at = ? WHERE game_id = ? AND id = ?")
      .bind(row.revision, now, gameId, subjectId)
      .run();
  }
  return { revision: row.revision, width: sanitized.width, height: sanitized.height };
}

export async function removePhoto(
  db: D1Database,
  gameId: string,
  kind: PhotoKind,
  subjectId: string,
  uploaderPlayerId: string,
  now: string,
  deadline = Number.MAX_SAFE_INTEGER,
): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO photos
       (game_id, kind, subject_id, uploader_player_id, revision, jpeg, width, height, updated_at)
       SELECT id, ?, ?, ?, 1, NULL, NULL, NULL, ? FROM games
        WHERE id = ? AND archived_at IS NULL AND unixepoch('subsec') * 1000 < ?
          AND EXISTS (SELECT 1 FROM players WHERE game_id = games.id AND id = ? AND status <> 'removed')
       ON CONFLICT(game_id, kind, subject_id) DO UPDATE SET
         uploader_player_id = excluded.uploader_player_id,
         revision = photos.revision + 1,
         jpeg = NULL, width = NULL, height = NULL, updated_at = excluded.updated_at
       RETURNING revision`,
    )
    .bind(kind, subjectId, uploaderPlayerId, now, gameId, deadline, uploaderPlayerId)
    .first<{ revision: number }>();
  if (!row) {
    throw await photoWriteError(db, gameId, uploaderPlayerId, "The photo removal could not be stored.");
  }
  if (kind === "player") {
    await db
      .prepare("UPDATE players SET photo_revision = MAX(photo_revision, ?), updated_at = ? WHERE game_id = ? AND id = ?")
      .bind(row.revision, now, gameId, subjectId)
      .run();
  }
  return row.revision;
}

export async function addGiftPhoto(
  db: D1Database,
  gameId: string,
  giftId: string,
  playerId: string,
  source: ArrayBuffer,
  now: string,
  deadline = Number.MAX_SAFE_INTEGER,
): Promise<{ revision: number; width: number; height: number }> {
  const sanitized = sanitizeJpeg(new Uint8Array(source));
  // Check the persisted holding as part of the write. A swap may commit while the phone uploads.
  const saved = await db.prepare(
    `INSERT INTO photos
       (game_id, kind, subject_id, uploader_player_id, revision, jpeg, width, height, updated_at)
     SELECT id, 'gift', ?, ?, 1, ?, ?, ?, ? FROM games
      WHERE id = ? AND archived_at IS NULL AND unixepoch('subsec') * 1000 < ?
        AND EXISTS (SELECT 1 FROM players WHERE game_id = games.id AND id = ? AND status <> 'removed')
        AND EXISTS (
          SELECT 1 FROM json_each(games.state_json, '$.holderByGift') AS holder
          JOIN json_each(games.state_json, '$.gifts') AS gift ON gift.key = holder.key
          WHERE holder.key = ?
            AND json_extract(holder.value, '$.kind') = 'player'
            AND json_extract(holder.value, '$.playerId') = ?
            AND json_extract(gift.value, '$.kind') = 'ordinary'
            AND json_extract(gift.value, '$.revealedAt') IS NOT NULL
        )
     ON CONFLICT(game_id, kind, subject_id) DO UPDATE SET
       uploader_player_id = excluded.uploader_player_id,
       revision = photos.revision + 1,
       jpeg = excluded.jpeg,
       width = excluded.width,
       height = excluded.height,
       updated_at = excluded.updated_at
     WHERE photos.jpeg IS NULL
     RETURNING revision`,
  ).bind(
    giftId, playerId, sanitized.bytes.buffer, sanitized.width, sanitized.height, now,
    gameId, deadline, playerId, giftId, playerId,
  ).first<{ revision: number }>();

  if (!saved) {
    const failure = await photoWriteError(db, gameId, playerId, "The gift photo could not be stored.");
    if (failure.code !== "photo_unconfirmed") throw failure;
    const existing = await db.prepare(
      "SELECT 1 FROM photos WHERE game_id = ? AND kind = 'gift' AND subject_id = ? AND jpeg IS NOT NULL",
    ).bind(gameId, giftId).first();
    if (existing) throw new HttpError(409, "This gift already has a photo. Refresh to see it.", "gift_photo_exists");
    throw new HttpError(403, "You can only add a photo of the opened gift you’re holding. Refresh to check who has it.", "photo_forbidden");
  }

  return { revision: saved.revision, width: sanitized.width, height: sanitized.height };
}

export async function readPhoto(
  db: D1Database,
  gameId: string,
  kind: PhotoKind,
  subjectId: string,
): Promise<PhotoRow> {
  const row = await db
    .prepare(
      "SELECT revision, jpeg, width, height, updated_at FROM photos WHERE game_id = ? AND kind = ? AND subject_id = ?",
    )
    .bind(gameId, kind, subjectId)
    .first<StoredPhotoRow>();
  if (!row?.jpeg) throw new HttpError(404, "Photo not found.", "photo_not_found");
  const { jpeg, ...metadata } = row;
  return { ...metadata, ...normalizePhotoBlob(jpeg, kind) };
}
