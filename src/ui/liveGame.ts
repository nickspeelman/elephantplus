import { useEffect, useRef, useState } from "react";
import { initiativeWeightForWait } from "../engine/math";
import { apiUrl } from "./api";
import { asArray, asRecord, publicBoardFromResponse, type JsonRecord, type NormalizedSnapshot } from "./model";

export type LiveStatus = "connecting" | "syncing" | "live" | "reconnecting";

export interface BoardFrame {
  board: JsonRecord;
  receivedAt: number;
}

type LiveMessage = { type: "hello" | "watermark"; revision: number } | {
  type: "update";
  fromRevision: number;
  revision: number;
  changes: JsonRecord;
};

const pollMilliseconds = 15_000;
const helloTimeoutMilliseconds = 8_000;
const heartbeatMilliseconds = 10_000;

export function boardRevision(board: JsonRecord): number | undefined {
  const revision = board.publicRevision;
  return typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
}

export function responseBoardRevision(source: unknown): number | undefined {
  return boardRevision(asRecord(publicBoardFromResponse(source)));
}

function messageFromWire(value: unknown): LiveMessage | undefined {
  if (typeof value !== "string") return;
  let message: JsonRecord;
  try { message = asRecord(JSON.parse(value)); } catch { return; }
  const revision = boardRevision({ publicRevision: message.revision });
  if (revision === undefined) return;
  if (message.type === "hello" || message.type === "watermark") return { type: message.type, revision };
  const fromRevision = boardRevision({ publicRevision: message.fromRevision });
  if (message.type === "update" && fromRevision !== undefined && fromRevision < revision
    && message.changes && typeof message.changes === "object" && !Array.isArray(message.changes)) {
    return { type: "update", fromRevision, revision, changes: asRecord(message.changes) };
  }
}

function liveUrl(path: string): string {
  const url = new URL(apiUrl(path), window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

export function useGameLive({ path, source, refresh, fetchOnStart = true, visibleOnly = true }: {
  path?: string;
  source: unknown;
  refresh: () => Promise<unknown>;
  fetchOnStart?: boolean;
  visibleOnly?: boolean;
}) {
  const input = useRef({ source, refresh });
  input.current = { source, refresh };
  const receiveSnapshot = useRef<(value: unknown) => void>(undefined);
  const [frame, setFrame] = useState<(BoardFrame & { path: string })>();
  const [connection, setConnection] = useState<{ path: string; status: LiveStatus; lastSync?: number }>();

  useEffect(() => {
    if (!path) return;
    const activePath = path;
    let disposed = false;
    let socket: WebSocket | undefined;
    let helloTimer: number | undefined;
    let heartbeatTimer: number | undefined;
    let replyTimer: number | undefined;
    let retryTimer: number | undefined;
    let pollTimer: number | undefined;
    let retryCount = 0;
    let lastWake = -Infinity;
    let subscribed = false;
    let serverRevision: number | undefined;
    let board: JsonRecord = {};
    let pending: Extract<LiveMessage, { type: "update" }>[] = [];
    let snapshotInFlight = false;
    let requestedRevision: number | undefined;
    const canConnect = () => !visibleOnly || document.visibilityState !== "hidden";

    function report(status: LiveStatus, synced = false) {
      if (disposed) return;
      setConnection((previous) => ({
        path: activePath,
        status,
        lastSync: synced ? Date.now() : previous?.path === activePath ? previous.lastSync : undefined,
      }));
    }

    function publish(next: JsonRecord) {
      board = next;
      setFrame({ path: activePath, board: next, receivedAt: performance.now() });
    }

    function pollWhileWaiting() {
      pollTimer ??= window.setInterval(requestSnapshot, pollMilliseconds);
    }

    function reconcile() {
      let revision = boardRevision(board);
      while (revision !== undefined && pending.length) {
        const update = pending[0]!;
        if (update.revision <= revision) { pending.shift(); continue; }
        if (update.fromRevision !== revision) break;
        pending.shift();
        publish({ ...board, ...update.changes, publicRevision: update.revision });
        revision = update.revision;
      }
      if (!subscribed || serverRevision === undefined) return;
      if (revision !== undefined && revision >= serverRevision) {
        window.clearInterval(pollTimer);
        pollTimer = undefined;
        retryCount = 0;
        report("live", true);
      } else {
        pollWhileWaiting();
        report("syncing");
        if (!snapshotInFlight && requestedRevision !== serverRevision) {
          requestedRevision = serverRevision;
          requestSnapshot();
        }
      }
    }

    function acceptSnapshot(value: unknown) {
      if (disposed) return;
      const next = asRecord(publicBoardFromResponse(value));
      const revision = boardRevision(next);
      const current = boardRevision(board);
      if (revision === undefined || (current !== undefined && revision < current)) return;
      if (revision === current && typeof next.asOf === "string" && typeof board.asOf === "string" && next.asOf < board.asOf) return;
      if (next !== board) publish(next);
      reconcile();
    }

    function requestSnapshot() {
      if (disposed || snapshotInFlight || !canConnect()) return;
      snapshotInFlight = true;
      void input.current.refresh().then(acceptSnapshot, () => undefined).finally(() => {
        snapshotInFlight = false;
        reconcile();
      });
    }

    function closeSocket() {
      const old = socket;
      socket = undefined;
      subscribed = false;
      serverRevision = undefined;
      requestedRevision = undefined;
      pending = [];
      window.clearTimeout(helloTimer);
      window.clearInterval(heartbeatTimer);
      window.clearTimeout(replyTimer);
      old?.close();
    }

    function lost() {
      closeSocket();
      if (disposed || !canConnect()) return;
      report("reconnecting");
      pollWhileWaiting();
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(retryCount, 5));
      retryCount += 1;
      retryTimer = window.setTimeout(connect, Math.min(30_000, delay * (0.8 + Math.random() * 0.4)));
    }

    function connect() {
      if (disposed || socket || !canConnect()) return;
      let next: WebSocket;
      try { next = new WebSocket(liveUrl(activePath)); } catch { lost(); return; }
      socket = next;
      helloTimer = window.setTimeout(() => { if (socket === next) lost(); }, helloTimeoutMilliseconds);
      next.onerror = () => { if (socket === next) lost(); };
      next.onclose = (event) => {
        if (socket !== next) return;
        lost();
        if (event.code === 4001 || event.code === 4003) requestSnapshot();
      };
      next.onmessage = (event) => {
        if (socket !== next) return;
        if (event.data === "pong") {
          window.clearTimeout(replyTimer);
          return;
        }
        const message = messageFromWire(event.data);
        if (message?.type === "hello") {
          if (subscribed) return;
          window.clearTimeout(helloTimer);
          subscribed = true;
          serverRevision = message.revision;
          heartbeatTimer = window.setInterval(() => {
            replyTimer = window.setTimeout(() => { if (socket === next) lost(); }, helloTimeoutMilliseconds);
            try { next.send("ping"); } catch { lost(); }
          }, heartbeatMilliseconds);
        } else if (message?.type === "watermark" && subscribed) {
          window.clearTimeout(replyTimer);
          serverRevision = Math.max(serverRevision ?? 0, message.revision);
        } else if (message?.type === "update" && subscribed) {
          serverRevision = Math.max(serverRevision ?? 0, message.revision);
          pending.push(message);
          if (pending.length > 64) pending = pending.slice(-1);
        } else return;
        reconcile();
      };
    }

    function wake() {
      window.clearTimeout(retryTimer);
      if (!canConnect()) {
        window.clearInterval(pollTimer);
        pollTimer = undefined;
        closeSocket();
        return;
      }
      const current = performance.now();
      if (socket && current - lastWake < 100) return;
      lastWake = current;
      closeSocket();
      report("connecting");
      pollWhileWaiting();
      requestSnapshot();
      connect();
    }

    function pageShown(event: PageTransitionEvent) {
      if (event.persisted) wake();
    }

    function offline() {
      window.clearTimeout(retryTimer);
      closeSocket();
      report("reconnecting");
      if (canConnect()) pollWhileWaiting();
    }

    receiveSnapshot.current = acceptSnapshot;
    acceptSnapshot(input.current.source);
    void Promise.resolve().then(() => {
      if (disposed || !canConnect()) return;
      report("connecting");
      pollWhileWaiting();
      if (fetchOnStart) requestSnapshot();
      connect();
    });
    if (visibleOnly) document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", pageShown);
    window.addEventListener("online", wake);
    window.addEventListener("offline", offline);
    return () => {
      disposed = true;
      receiveSnapshot.current = undefined;
      window.clearTimeout(retryTimer);
      window.clearInterval(pollTimer);
      closeSocket();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", pageShown);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", offline);
    };
  }, [path, fetchOnStart, visibleOnly]);

  useEffect(() => { receiveSnapshot.current?.(source); }, [source]);

  const current = frame?.path === path ? frame : undefined;
  return {
    frame: current,
    status: path && connection?.path === path ? connection.status : undefined,
    lastSync: path && connection?.path === path ? connection.lastSync : undefined,
  };
}

export function newerPublicBoard(source: unknown, frame: BoardFrame | undefined): JsonRecord | undefined {
  if (!frame) return;
  const previous = asRecord(publicBoardFromResponse(source));
  const revision = boardRevision(frame.board);
  if (frame.board.gameId === previous.gameId && revision !== undefined && revision > (boardRevision(previous) ?? -1)) return frame.board;
}

export function mergePublicBoard(source: unknown, board: JsonRecord, player?: JsonRecord): unknown {
  const envelope = asRecord(source);
  const data = Object.keys(asRecord(envelope.snapshot)).length ? asRecord(envelope.snapshot) : envelope;
  const snapshot = {
    ...data,
    publicBoard: board,
    game: {
      ...asRecord(data.game),
      phase: board.phase,
      version: board.version,
      rosterFrozen: board.rosterFrozen,
      poolRevision: board.poolRevision,
      archived: board.archived,
      archivedAt: board.archivedAt,
    },
    photoRevisions: board.photoRevisions ?? data.photoRevisions,
    pool: {
      ...asRecord(data.pool),
      ...asRecord(board.pool),
      open: asRecord(board.pool).status === "open",
      leaderPlayerIds: asRecord(board.pool).favoritePlayerIds,
    },
    ...(player && { player }),
  };
  return { ...envelope, snapshot, publicBoard: board, publicEvents: [] };
}

export function mergePlayerBoard(source: unknown, previous: NormalizedSnapshot, board: JsonRecord): unknown {
  const player = { ...asRecord(previous.raw.player) };
  const players = asArray(board.players).map(asRecord);
  const own = players.find((row) => row.id === previous.ownPlayerId);
  if (own?.giftId !== player.giftId) {
    player.giftId = own?.giftId;
    delete player.currentMysteryBox;
  }
  const gift = asArray(board.gifts).map(asRecord).find((row) => row.id === own?.giftId);
  const photographed = asArray(board.photoRevisions).map(asRecord)
    .some((photo) => photo.kind === "gift" && photo.subjectId === gift?.id && photo.present);
  player.giftPhotoUpload = gift?.kind === "ordinary" && !photographed
    ? { giftId: gift.id, giftName: gift.name }
    : undefined;
  const result = asRecord(board.settlement);
  player.feedbackOpen = result.revealed === true || (board.archived === true && board.phase !== "lobby");
  if (result.revealed === true && (result.zonkColor === "red" || result.zonkColor === "blue")) {
    player.revealedBoxContents = { red: result.zonkColor === "red" ? "zonk" : "good", blue: result.zonkColor === "blue" ? "zonk" : "good" };
  }
  const merged = asRecord(mergePublicBoard(source, board, player));
  const data = asRecord(merged.snapshot);
  const pool = asRecord(data.pool);
  if (pool.status === "open" || pool.status === "frozen") {
    const trading = new Set(players.filter((row) => row.status === "trading").map((row) => row.id));
    pool.slots = asArray(pool.slots).map((value) => {
      const slot = asRecord(value);
      return slot.targetPlayerId && !trading.has(slot.targetPlayerId)
        ? { index: slot.index, slotIndex: slot.slotIndex }
        : slot;
    });
  }
  return merged;
}

export function useLiveDrawWeights(snapshot: NormalizedSnapshot | undefined, frame: BoardFrame | undefined): NormalizedSnapshot | undefined {
  const [clock, setClock] = useState(0);
  const active = snapshot?.phase === "round3" && frame?.board.paused === false;
  useEffect(() => {
    if (!active) return;
    setClock(performance.now());
    const timer = window.setInterval(() => setClock(performance.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);

  if (snapshot?.phase !== "round3" || !frame || frame.board.version !== snapshot.version) return snapshot;
  const weights = new Map(asArray(asRecord(frame.board.round3).weights).map((value) => {
    const row = asRecord(value);
    return [row.playerId, row.activeWaitMilliseconds] as const;
  }));
  const activeTime = active ? Math.max(0, clock - frame.receivedAt) : 0;
  if (!weights.size) return snapshot;
  return {
    ...snapshot,
    players: snapshot.players.map((player) => {
      const time = weights.get(player.id);
      return typeof time === "number" ? { ...player, drawWeight: initiativeWeightForWait(time + activeTime) } : player;
    }),
  };
}
