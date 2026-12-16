import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPublicBoard } from "../src/worker/live-public";
import { LiveRoom } from "../src/worker/live-room";
import type { Env } from "../src/worker/types";

vi.mock("../src/worker/live-public", () => ({ loadPublicBoard: vi.fn() }));

const gameId = "live-room";
const publicRead = vi.mocked(loadPublicBoard);
const startsAt = Date.parse("2026-12-15T19:00:00.000Z");

function post(room: LiveRoom, path: string, values: Record<string, unknown>): Promise<Response> {
  return room.fetch(new Request(`https://room.internal/${path}`, {
    method: "POST",
    body: JSON.stringify({ gameId, ...values }),
  }));
}

function fixture() {
  const values = new Map<string, unknown>();
  const sockets: Array<{
    sessionId: string;
    send: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    deserializeAttachment: () => Record<string, unknown>;
  }> = [];
  let alarmAt: number | null = null;
  let autoResponse: WebSocketRequestResponsePair | null = null;
  let idle = Promise.resolve();
  const scope = {
    storage: {
      get: async (key: string) => structuredClone(values.get(key)),
      put: async (key: string, value: unknown) => { values.set(key, structuredClone(value)) },
      getAlarm: async () => alarmAt,
      setAlarm: async (at: number) => { alarmAt = at },
      deleteAlarm: async () => { alarmAt = null },
    },
    blockConcurrencyWhile<T>(run: () => Promise<T>): Promise<T> {
      const result = idle.then(run);
      idle = result.then(() => {}, () => {});
      return result;
    },
    getWebSockets: (tag?: string) => tag ? sockets.filter(socket => tag === `session:${socket.sessionId}`) : sockets,
    getWebSocketAutoResponse: () => autoResponse,
    setWebSocketAutoResponse: (pair: WebSocketRequestResponsePair) => { autoResponse = pair },
  };
  const restart = () => new LiveRoom(scope as unknown as DurableObjectState, {} as Env);
  const room = restart();
  return {
    room,
    alarmAt: () => alarmAt,
    autoResponse: () => autoResponse,
    addSocket(sessionId: string, attachment: Record<string, unknown>) {
      const socket = { sessionId, send: vi.fn(), close: vi.fn(), deserializeAttachment: () => attachment };
      sockets.push(socket);
      return socket;
    },
    async fireAlarm(at: number) {
      vi.setSystemTime(at);
      alarmAt = null;
      await restart().alarm();
    },
  };
}

function board(publicRevision: number, observedAtMs: number, values: Record<string, unknown> = {}) {
  return { board: { publicRevision, players: [{ id: "maya" }], ...values }, observedAtMs };
}

describe("hibernating live room", () => {
  beforeEach(() => {
    publicRead.mockReset();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(startsAt);
    vi.stubGlobal("WebSocketRequestResponsePair", class {
      constructor(readonly request: string, readonly response: string) {}
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("recovers the final committed update after hibernation and stops reading once its deadline has passed", async () => {
    const f = fixture();
    const viewer = f.addSocket("maya-session", { role: "player", playerId: "maya", expiresAt: startsAt + 60_000 });
    const attemptId = "lost-notification";
    const deadline = startsAt + 4_000;
    expect((await post(f.room, "prepare", { attemptId, deadline })).status).toBe(204);
    expect(publicRead).not.toHaveBeenCalled();
    expect(f.alarmAt()).toBe(startsAt + 2_000);

    publicRead.mockResolvedValueOnce(board(3, startsAt + 2_000, { prompt: "Maya is acting" }));
    await f.fireAlarm(startsAt + 2_000);
    expect(viewer.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({
      type: "update", fromRevision: 0, revision: 3,
      changes: { publicRevision: 3, players: [{ id: "maya" }], prompt: "Maya is acting" },
    }));
    expect(f.alarmAt()).toBe(deadline);

    publicRead.mockResolvedValueOnce(board(3, deadline, { prompt: "Maya is acting" }));
    await f.fireAlarm(deadline);
    expect(viewer.send).toHaveBeenCalledTimes(1);
    expect(f.alarmAt()).toBeNull();
    await f.fireAlarm(deadline + 60_000);
    expect(publicRead).toHaveBeenCalledTimes(2);
    expect(f.autoResponse()).toMatchObject({
      request: "ping", response: JSON.stringify({ type: "watermark", revision: 3 }),
    });
  });

  it("keeps a prepared attempt armed after a failed or pre-deadline primary read", async () => {
    const f = fixture();
    const attemptId = "slow-commit";
    const deadline = startsAt + 3_000;
    await post(f.room, "prepare", { attemptId, deadline });
    publicRead.mockRejectedValueOnce(new Error("temporary D1 failure"));
    await f.fireAlarm(startsAt + 2_000);
    expect(f.alarmAt()).toBe(startsAt + 4_000);

    publicRead.mockResolvedValueOnce(board(1, deadline - 1));
    await f.fireAlarm(startsAt + 4_000);
    expect(f.alarmAt()).toBe(startsAt + 6_000);

    publicRead.mockResolvedValueOnce(board(2, startsAt + 6_000));
    await f.fireAlarm(startsAt + 6_000);
    expect(f.alarmAt()).toBeNull();
  });

  it("coalesces top-level changes, clears removed fields, and ignores a late older snapshot", async () => {
    const f = fixture();
    const deadline = startsAt + 30_000;
    await post(f.room, "prepare", { attemptId: "baseline", deadline });
    publicRead.mockResolvedValueOnce(board(4, startsAt, { phase: "round3", roundDivider: { nextRound: 3 } }));
    await post(f.room, "flush", { attemptId: "baseline" });
    expect(f.alarmAt()).toBeNull();
    const viewer = f.addSocket("host-session", { role: "host", expiresAt: startsAt + 60_000 });

    await post(f.room, "prepare", { attemptId: "first", deadline });
    await post(f.room, "prepare", { attemptId: "second", deadline });
    let finishOlderRead!: (value: ReturnType<typeof board>) => void;
    let olderReadStarted!: () => void;
    const started = new Promise<void>(resolve => { olderReadStarted = resolve });
    publicRead.mockImplementationOnce(() => new Promise(resolve => {
      finishOlderRead = resolve;
      olderReadStarted();
    }));
    const firstFlush = post(f.room, "flush", { attemptId: "first" });
    await started;
    publicRead.mockResolvedValueOnce(board(6, startsAt, { phase: "round3", prompt: "Maya is acting" }));
    await post(f.room, "flush", { attemptId: "second" });
    await post(f.room, "prepare", { attemptId: "third", deadline });
    finishOlderRead(board(5, startsAt, { phase: "round3", prompt: "Waiting" }));
    await firstFlush;

    expect(viewer.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({
      type: "update", fromRevision: 4, revision: 6,
      changes: { publicRevision: 6, roundDivider: null, prompt: "Maya is acting" },
    }));
    expect(f.autoResponse()?.response).toBe(JSON.stringify({ type: "watermark", revision: 6 }));
    expect(f.alarmAt()).not.toBeNull();
    publicRead.mockResolvedValueOnce(board(6, startsAt, { phase: "round3", prompt: "Maya is acting" }));
    await post(f.room, "flush", { attemptId: "third" });
    expect(viewer.send).toHaveBeenCalledTimes(1);
    expect(f.alarmAt()).toBeNull();
  });

  it("closes expired and removed seats before publishing and revokes a specific session", async () => {
    const f = fixture();
    const expiry = startsAt + 60_000;
    const host = f.addSocket("host", { role: "host", expiresAt: expiry });
    const expired = f.addSocket("expired", { role: "player", playerId: "maya", expiresAt: startsAt });
    const removed = f.addSocket("removed", { role: "player", playerId: "lee", expiresAt: expiry });
    publicRead.mockResolvedValueOnce(board(1, startsAt));
    await post(f.room, "flush", { attemptId: "complete" });

    expect(host.send).toHaveBeenCalledTimes(1);
    expect(expired.send).not.toHaveBeenCalled();
    expect(expired.close).toHaveBeenCalledWith(4001, "Session expired");
    expect(removed.send).not.toHaveBeenCalled();
    expect(removed.close).toHaveBeenCalledWith(4003, "Player removed");

    const recovered = f.addSocket("new-session", { role: "player", playerId: "maya", expiresAt: expiry });
    expect((await post(f.room, "revoke", { sessionId: "host" })).status).toBe(204);
    expect(host.close).toHaveBeenCalledWith(4001, "Session ended");
    expect(recovered.close).not.toHaveBeenCalled();
    const staleHost = await f.room.fetch(new Request("https://room.internal/connect", {
      headers: {
        upgrade: "websocket",
        "x-live-game-id": gameId,
        "x-live-role": "host",
        "x-live-session-id": "host",
        "x-live-expires-at": new Date(expiry).toISOString(),
        "x-live-revision": "1",
      },
    }));
    expect(staleHost.status).toBe(401);
  });
});
