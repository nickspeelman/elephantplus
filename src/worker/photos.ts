import { sanitizeJpeg } from "./jpeg";
import { HttpError } from "./types";

export type PhotoKind = "player" | "gift";

interface PhotoRow {
  revision: number;
  jpeg: ArrayBuffer | null;
  width: number | null;
  height: number | null;
  updated_at: string;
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
  await db
    .prepare(
      `INSERT INTO photos
       (game_id, kind, subject_id, uploader_player_id, revision, jpeg, width, height, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
       ON CONFLICT(game_id, kind, subject_id) DO UPDATE SET
         uploader_player_id = excluded.uploader_player_id,
         revision = photos.revision + 1,
         jpeg = excluded.jpeg,
         width = excluded.width,
         height = excluded.height,
         updated_at = excluded.updated_at`,
    )
    .bind(
      gameId,
      kind,
      subjectId,
      uploaderPlayerId,
      sanitized.bytes.buffer,
      sanitized.width,
      sanitized.height,
      now,
    )
    .run();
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
  await db
    .prepare(
      `INSERT INTO photos
       (game_id, kind, subject_id, uploader_player_id, revision, jpeg, width, height, updated_at)
       VALUES (?, ?, ?, ?, 1, NULL, NULL, NULL, ?)
       ON CONFLICT(game_id, kind, subject_id) DO UPDATE SET
         uploader_player_id = excluded.uploader_player_id,
         revision = photos.revision + 1,
         jpeg = NULL, width = NULL, height = NULL, updated_at = excluded.updated_at`,
    )
    .bind(gameId, kind, subjectId, uploaderPlayerId, now)
    .run();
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
    .first<PhotoRow>();
  if (!row?.jpeg) throw new HttpError(404, "Photo not found.", "photo_not_found");
  return row;
}
