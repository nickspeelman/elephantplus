import { randomId } from "./crypto";
import { readGameView } from "./db";
import { augmentPublic } from "./projection";
import type { AuthSession, Env, GameRow, PhotoRevision } from "./types";
import { HttpError } from "./types";

const WRITE_WINDOW_MS = 15_000;
type BackgroundWork = Pick<ExecutionContext, "waitUntil">;

export function joinUrl(env: Env, code: string): string {
  const url = new URL(env.PUBLIC_APP_URL);
  url.searchParams.set("view", "player");
  url.searchParams.set("game", code);
  return url.toString();
}

export function liveBoard(
  projection: Record<string, unknown>,
  revision: number,
  photos: PhotoRevision[],
  archivedAt?: string | null,
): Record<string, unknown> & { publicRevision: number } {
  const board = { ...projection, publicRevision: revision, photoRevisions: photos } as Record<string, unknown> & { publicRevision: number };
  if (!archivedAt) return board;
  Object.assign(board, {
    archived: true,
    archivedAt,
    prompt: "This game has been closed by the host.",
    decisionPlayerId: undefined,
    scheduledPlayerId: undefined,
    nextScheduledPlayerId: undefined,
    pool: { status: ["round3", "reveal", "finished"].includes(String(board.phase)) ? "frozen" : "closed", favoritePlayerIds: [] },
  });
  delete board.joinUrl;
  delete board.initiative;
  return board;
}

/** Read only the last committed public projection, without loading individual bets. */
export async function loadPublicBoard(env: Env, gameId: string) {
  const view = await readGameView(env.DB, gameId, false);
  if (!view) return null;
  const { row, state, photos, observedAtMs } = view;
  const favorites = JSON.parse(row.pool_favorites_json) as string[];
  const projection = augmentPublic(state, new Date(observedAtMs).toISOString(), joinUrl(env, row.code), favorites);
  return { board: liveBoard(projection, row.public_revision, photos, row.archived_at), observedAtMs };
}

function roomStub(env: Env, gameId: string): DurableObjectStub {
  return env.LIVE_ROOMS.get(env.LIVE_ROOMS.idFromName(gameId));
}

function roomPost(room: DurableObjectStub, path: string, payload: Record<string, unknown>): Promise<Response> {
  return room.fetch(`https://live-room.internal/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
}

export async function withLiveCommit<T>(env: Env, ctx: BackgroundWork, gameId: string, write: (deadline: number) => Promise<T>): Promise<T> {
  const room = roomStub(env, gameId);
  const ticket = { gameId, attemptId: randomId("delivery"), deadline: Date.now() + WRITE_WINDOW_MS };
  try {
    if (!(await roomPost(room, "prepare", ticket)).ok) throw new Error("Live delivery intent was rejected");
  } catch {
    throw new HttpError(503, "Live delivery is temporarily unavailable. Try the same action again.", "live_prepare_failed");
  }
  const result = await write(ticket.deadline);
  // If D1 or this request fails ambiguously, the persisted alarm reads the
  // committed revision. Never let notification failure change an HTTP receipt.
  ctx.waitUntil(roomPost(room, "flush", ticket).catch(() => undefined));
  return result;
}

export function revokeLiveSession(env: Env, ctx: BackgroundWork, gameId: string, sessionId: string): void {
  ctx.waitUntil(roomPost(roomStub(env, gameId), "revoke", { gameId, sessionId }).catch(() => undefined));
}

export function connectLive(env: Env, row: GameRow, session: AuthSession, request: Request): Promise<Response> {
  if (request.headers.get("Origin") !== env.ALLOWED_ORIGIN) {
    throw new HttpError(403, "This frontend origin is not allowed.", "origin_not_allowed");
  }
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    throw new HttpError(426, "A WebSocket upgrade is required.", "websocket_required");
  }
  const headers = new Headers({
    Upgrade: "websocket",
    "x-live-game-id": row.id,
    "x-live-role": session.role,
    "x-live-session-id": session.id,
    "x-live-expires-at": session.expiresAt,
    "x-live-revision": String(row.public_revision),
  });
  if (session.playerId) headers.set("x-live-player-id", session.playerId);
  return roomStub(env, row.id).fetch("https://live-room.internal/connect", { headers });
}
