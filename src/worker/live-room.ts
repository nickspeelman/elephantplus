import { loadPublicBoard } from "./live-public";
import type { Env } from "./types";

const ROOM_STATE = "room";
const RECOVERY_DELAY_MS = 2_000;

type PublicBoard = Record<string, unknown> & { publicRevision: number };

interface PendingAttempt {
  id: string;
  deadline: number;
}

interface StoredRoom {
  gameId: string;
  board?: PublicBoard;
  pending: PendingAttempt[];
}

interface LiveAttachment {
  role: "host" | "player";
  playerId?: string;
  expiresAt: number;
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function changesBetween(previous: PublicBoard | undefined, next: PublicBoard): Record<string, unknown> {
  const keys = new Set([...Object.keys(previous ?? {}), ...Object.keys(next)]);
  return Object.fromEntries(
    [...keys]
      .filter(key => JSON.stringify(previous?.[key]) !== JSON.stringify(next[key]))
      .map(key => [key, next[key] ?? null]),
  );
}

function hasPlayer(board: PublicBoard, playerId: string | undefined): boolean {
  return Array.isArray(board.players) && board.players.some(player => player?.id === playerId);
}

function closeSocket(socket: WebSocket, code?: number, message?: string): void {
  try {
    socket.close(code, message);
  } catch {
    // A socket can disappear while the object is processing a publish or close.
  }
}

/** The only fetch caller is the Worker binding. The Worker authenticates upgrades. */
export class LiveRoom {
  constructor(private readonly ctx: DurableObjectState, private readonly env: Env) {}

  async fetch(request: Request): Promise<Response> {
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname === "/connect") return this.connect(request);
    if (request.method !== "POST") return new Response(null, { status: 404 });

    let body: Record<string, unknown>;
    try {
      const value: unknown = await request.json();
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid live room request");
      body = value as Record<string, unknown>;
    } catch {
      return new Response(null, { status: 400 });
    }
    const { gameId, attemptId, deadline, sessionId } = body;
    if (typeof gameId !== "string" || !gameId) return new Response(null, { status: 400 });
    if (pathname === "/prepare" && typeof attemptId === "string" && attemptId && isRevision(deadline)) {
      return this.prepare(gameId, attemptId, deadline);
    }
    if (pathname === "/flush" && typeof attemptId === "string" && attemptId) {
      return this.flush(gameId, attemptId);
    }
    if (pathname === "/revoke" && typeof sessionId === "string" && sessionId) {
      return this.revoke(gameId, sessionId);
    }
    return new Response(null, { status: 400 });
  }

  async alarm(): Promise<void> {
    const room = await this.ctx.storage.get<StoredRoom>(ROOM_STATE);
    if (room?.pending.length) await this.flush(room.gameId);
  }

  webSocketMessage(socket: WebSocket): void {
    closeSocket(socket, 1008, "The live room only sends updates");
  }

  webSocketClose(socket: WebSocket, code: number, reason: string): void {
    if (code === 1006) return;
    if (code === 1000 || (code >= 3000 && code <= 4999)) closeSocket(socket, code, reason);
    else closeSocket(socket);
  }

  webSocketError(socket: WebSocket): void {
    closeSocket(socket, 1011, "Live connection interrupted");
  }

  private async connect(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response(null, { status: 426 });
    }
    const gameId = request.headers.get("x-live-game-id");
    const role = request.headers.get("x-live-role");
    const sessionId = request.headers.get("x-live-session-id");
    const playerId = request.headers.get("x-live-player-id") ?? undefined;
    const expiresAt = Date.parse(request.headers.get("x-live-expires-at") ?? "");
    const verifiedRevision = Number(request.headers.get("x-live-revision") ?? 0);
    if (!gameId || !sessionId || !isRevision(verifiedRevision) || !Number.isFinite(expiresAt)
      || (role !== "host" && (role !== "player" || !playerId))) {
      return new Response(null, { status: 400 });
    }

    return this.ctx.blockConcurrencyWhile(async () => {
      const room = await this.getRoom(gameId);
      if (!room) return new Response(null, { status: 409 });
      if (expiresAt <= Date.now() || await this.ctx.storage.get(this.sessionTag(sessionId))) {
        return new Response(null, { status: 401 });
      }
      const board = room.board;
      if (role === "player" && board && board.publicRevision >= verifiedRevision && !hasPlayer(board, playerId)) {
        return new Response(null, { status: 403 });
      }
      if (!await this.ctx.storage.get(ROOM_STATE)) await this.ctx.storage.put(ROOM_STATE, room);
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server, [this.sessionTag(sessionId)]);
      server.serializeAttachment({ role, expiresAt, playerId } satisfies LiveAttachment);
      const revision = Math.max(verifiedRevision, board?.publicRevision ?? 0);
      server.send(JSON.stringify({ type: "hello", revision }));
      this.advanceWatermark(revision);
      return new Response(null, { status: 101, webSocket: client });
    });
  }

  private prepare(gameId: string, attemptId: string, deadline: number): Promise<Response> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const room = await this.getRoom(gameId);
      if (!room || deadline <= Date.now()) return new Response(null, { status: 409 });
      const attempt = room.pending.find(candidate => candidate.id === attemptId);
      if (attempt && attempt.deadline !== deadline) return new Response(null, { status: 409 });
      if (!attempt) room.pending.push({ id: attemptId, deadline });
      await this.saveWithAlarm(room);
      return new Response(null, { status: 204 });
    });
  }

  private async flush(gameId: string, settledAttempt?: string): Promise<Response> {
    const room = await this.getRoom(gameId);
    if (!room) return new Response(null, { status: 409 });
    let loaded: Awaited<ReturnType<typeof loadPublicBoard>>;
    try {
      loaded = await loadPublicBoard(this.env, gameId);
      if (loaded && (!isRevision(loaded.board.publicRevision) || !Number.isFinite(loaded.observedAtMs))) {
        throw new Error("Invalid live room snapshot");
      }
    } catch {
      // Retain the intent when D1 is unavailable. Its next alarm retries the
      // primary read even if there is no other traffic in the room.
      await this.ctx.blockConcurrencyWhile(async () => {
        const latest = await this.getRoom(gameId);
        if (latest?.pending.length) await this.saveWithAlarm(latest);
      });
      return new Response(null, { status: 503 });
    }

    return this.ctx.blockConcurrencyWhile(async () => {
      const latest = await this.getRoom(gameId);
      if (!latest) return new Response(null, { status: 409 });
      if (!loaded) {
        for (const socket of this.ctx.getWebSockets()) closeSocket(socket, 4003, "Room no longer exists");
        latest.pending = [];
      } else {
        const { board, observedAtMs } = loaded;
        // D1 fences the mutation at its deadline. Only the timestamp of the
        // primary read can establish that no delayed commit may still occur.
        latest.pending = latest.pending.filter(attempt => attempt.id !== settledAttempt && attempt.deadline > observedAtMs);
        const previous = latest.board;
        if (!previous || board.publicRevision > previous.publicRevision) {
          const next = board as PublicBoard;
          this.publish(previous, next);
          latest.board = next;
        }
        this.advanceWatermark(board.publicRevision);
      }
      await this.saveWithAlarm(latest);
      return new Response(null, { status: 204 });
    });
  }

  private publish(previous: PublicBoard | undefined, next: PublicBoard): void {
    const now = Date.now();
    const message = JSON.stringify({
      type: "update",
      fromRevision: previous?.publicRevision ?? 0,
      revision: next.publicRevision,
      changes: changesBetween(previous, next),
    });
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment() as LiveAttachment | null;
      if (!attachment || attachment.expiresAt <= now) {
        closeSocket(socket, 4001, "Session expired");
        continue;
      }
      if (attachment.role === "player" && !hasPlayer(next, attachment.playerId)) {
        closeSocket(socket, 4003, "Player removed");
        continue;
      }
      try {
        socket.send(message);
      } catch {
        closeSocket(socket, 1011, "Live update interrupted");
      }
    }
  }

  private advanceWatermark(revision: number): void {
    // The runtime retains the response while its sockets hibernate. Inspect
    // the last response before replacing it, since a connect may have verified
    // a newer revision than this object's last published board.
    const response = this.ctx.getWebSocketAutoResponse()?.response;
    const previous = response?.startsWith("{") ? (JSON.parse(response) as { revision?: number }).revision : undefined;
    if (previous !== undefined && previous >= revision) return;
    const message = JSON.stringify({ type: "watermark", revision });
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", message));
  }

  private revoke(gameId: string, sessionId: string): Promise<Response> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const room = await this.getRoom(gameId);
      if (!room) return new Response(null, { status: 409 });
      const tag = this.sessionTag(sessionId);
      await this.ctx.storage.put(tag, true);
      for (const socket of this.ctx.getWebSockets(tag)) closeSocket(socket, 4001, "Session ended");
      return new Response(null, { status: 204 });
    });
  }

  private async getRoom(gameId: string): Promise<StoredRoom | null> {
    const room = await this.ctx.storage.get<StoredRoom>(ROOM_STATE);
    return room ? (room.gameId === gameId ? room : null) : { gameId, pending: [] };
  }

  private async saveWithAlarm(room: StoredRoom): Promise<void> {
    const alarm = await this.ctx.storage.getAlarm();
    const write = this.ctx.storage.put(ROOM_STATE, room);
    if (!room.pending.length && alarm !== null) {
      await Promise.all([write, this.ctx.storage.deleteAlarm()]);
    } else if (room.pending.length && alarm === null) {
      await Promise.all([write, this.ctx.storage.setAlarm(Date.now() + RECOVERY_DELAY_MS)]);
    } else {
      await write;
    }
  }

  private sessionTag(sessionId: string): string {
    return `session:${sessionId}`;
  }
}
