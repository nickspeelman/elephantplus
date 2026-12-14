import { sanitizeJpeg } from "./jpeg";
import { HttpError, removedSeatError } from "./types";

export type PhotoKind = "player" | "gift";

interface StoredPhotoRow {
  revision: number;
  // D1 converts a selected BLOB to a JavaScript number[], even when it was
  // originally bound as an ArrayBuffer. Local adapters may return a buffer or
  // view, so normalize every supported representation at this boundary.
  jpeg: unknown;
  width: number | null;
  height: number | null;
  updated_at: string;
}

export interface PhotoRow extends Omit<StoredPhotoRow, "jpeg"> {
  jpeg: Uint8Array<ArrayBuffer>;
}

export function normalizePhotoBlob(value: unknown): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer>;
  if (value instanceof ArrayBuffer) {
    bytes = new Uint8Array(value);
  } else if (ArrayBuffer.isView(value)) {
    bytes = Uint8Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  } else if (Array.isArray(value)
    && value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    bytes = Uint8Array.from(value as number[]);
  } else {
    throw new HttpError(500, "The stored photo could not be decoded.", "photo_corrupt");
  }
  if (bytes.byteLength < 4
    || bytes[0] !== 0xff || bytes[1] !== 0xd8
    || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) {
    throw new HttpError(500, "The stored photo is not a valid JPEG.", "photo_corrupt");
  }
  return bytes;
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
): Promise<{ revision: number; width: number; height: number }> {
  const sanitized = sanitizeJpeg(new Uint8Array(source));
  const written = await db
    .prepare(
      `INSERT INTO photos
       (game_id, kind, subject_id, uploader_player_id, revision, jpeg, width, height, updated_at)
       SELECT id, ?, ?, ?, 1, ?, ?, ?, ? FROM games
        WHERE id = ? AND archived_at IS NULL
          AND EXISTS (SELECT 1 FROM players WHERE game_id = games.id AND id = ? AND status <> 'removed')
       ON CONFLICT(game_id, kind, subject_id) DO UPDATE SET
         uploader_player_id = excluded.uploader_player_id,
         revision = photos.revision + 1,
         jpeg = excluded.jpeg,
         width = excluded.width,
         height = excluded.height,
         updated_at = excluded.updated_at`,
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
      uploaderPlayerId,
    )
    .run();
  if (Number(written.meta.changes ?? 0) !== 1) {
    throw await photoWriteError(db, gameId, uploaderPlayerId, "The photo could not be stored.");
  }
  const row = await db
    .prepare("SELECT revision FROM photos WHERE game_id = ? AND kind = ? AND subject_id = ?")
    .bind(gameId, kind, subjectId)
    .first<{ revision: number }>();
  if (!row) throw new HttpError(500, "The photo could not be confirmed.", "photo_unconfirmed");
  if (kind === "player") {
    await db
      .prepare("UPDATE players SET photo_revision = ?, updated_at = ? WHERE game_id = ? AND id = ?")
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
): Promise<number> {
  const written = await db
    .prepare(
      `INSERT INTO photos
       (game_id, kind, subject_id, uploader_player_id, revision, jpeg, width, height, updated_at)
       SELECT id, ?, ?, ?, 1, NULL, NULL, NULL, ? FROM games
        WHERE id = ? AND archived_at IS NULL
          AND EXISTS (SELECT 1 FROM players WHERE game_id = games.id AND id = ? AND status <> 'removed')
       ON CONFLICT(game_id, kind, subject_id) DO UPDATE SET
         uploader_player_id = excluded.uploader_player_id,
         revision = photos.revision + 1,
         jpeg = NULL, width = NULL, height = NULL, updated_at = excluded.updated_at`,
    )
    .bind(kind, subjectId, uploaderPlayerId, now, gameId, uploaderPlayerId)
    .run();
  if (Number(written.meta.changes ?? 0) !== 1) {
    throw await photoWriteError(db, gameId, uploaderPlayerId, "The photo removal could not be stored.");
  }
  const row = await db
    .prepare("SELECT revision FROM photos WHERE game_id = ? AND kind = ? AND subject_id = ?")
    .bind(gameId, kind, subjectId)
    .first<{ revision: number }>();
  if (!row) throw new HttpError(500, "The photo removal could not be confirmed.", "photo_unconfirmed");
  if (kind === "player") {
    await db
      .prepare("UPDATE players SET photo_revision = ?, updated_at = ? WHERE game_id = ? AND id = ?")
      .bind(row.revision, now, gameId, subjectId)
      .run();
  }
  return row.revision;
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
  return { ...row, jpeg: normalizePhotoBlob(row.jpeg) };
}
