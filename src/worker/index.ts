import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { MAX_PROFILE_GIF_BYTES, PROFILE_GIF_MIME } from "../shared/profile-gif";
import {
  RuleError,
  applyGameCommand,
  createGame,
  giftInHostSlot,
  joinPlayer,
  undoLastHostAction,
  type GameCommand,
  type GameState,
  type HostUndoFrame,
  type PrizeHostSlotId,
} from "../engine";
import {
  makeSession,
  persistSession,
  readSession,
  requireCsrf,
  requireRole,
  revokeCurrentSession,
  setSessionCookie,
} from "./auth";
import { hmacDigest, randomId, randomToken, requestFingerprint, sha256, verifyPassword } from "./crypto";
import {
  archiveAndCreateGame,
  assertSessionGame,
  commitMainMutation,
  conditionalSessionInsert,
  getGameByCode,
  getGameById,
  getPlayer,
  getStoredCommand,
  hydrateState,
  insertNewGame,
  photoRevisions,
  readGameView,
  recentPublicEvents,
} from "./db";
import { engineContext } from "./engine-context";
import { buildGameExport } from "./export";
import { assertLoginAllowed, clearLoginFailures, loginKey, recordLoginFailure } from "./login";
import { connectLive, joinUrl, liveBoard, revokeLiveSession, withLiveCommit } from "./live-public";
import { addGiftPhoto, heldGiftForPhoto, readPhoto, removePhoto, storePhoto, type PhotoKind } from "./photos";
import { savePoolPick } from "./pool";
import { hostSnapshot, playerSnapshot } from "./projection";
import { deriveCharacterRejoinCode, deriveRejoinCode, formatRejoinCode, recoveryCredentialDigest, shortRecoveryUrl } from "./recovery";
import type { Env, GameRow, PhotoRevision, Variables } from "./types";
import { HttpError, removedSeatError } from "./types";
import { currentUndoFrame, recordUndoFrame } from "./undo";

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export { LiveRoom } from "./live-room";

function now(): string {
  return new Date().toISOString();
}

function randomCode(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, `${field} is required.`, "invalid_request");
  }
  return value.trim();
}

async function jsonBody(c: { req: { json<T>(): Promise<T> } }): Promise<Record<string, unknown>> {
  try {
    const value = await c.req.json<unknown>();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Send a valid JSON request body.", "invalid_json");
  }
}

function legacyRecoveryUrl(env: Env, code: string, token: string): string {
  const url = new URL(joinUrl(env, code));
  url.hash = new URLSearchParams({ recover: token }).toString();
  return url.toString();
}

async function resolveGame(db: D1Database, identifier: string): Promise<GameRow> {
  const row = (await getGameById(db, identifier)) ?? (await getGameByCode(db, identifier));
  if (!row) throw new HttpError(404, "Game not found.", "game_not_found");
  return row;
}

function assertGameActive(row: GameRow): void {
  if (row.archived_at) {
    throw new HttpError(409, "This game was closed by the host.", "game_archived", {
      archivedAt: row.archived_at,
    });
  }
}

function applyArchiveProjection(row: GameRow, snapshot: Record<string, unknown>): void {
  if (!row.archived_at) return;
  const game = snapshot.game && typeof snapshot.game === "object"
    ? snapshot.game as Record<string, unknown>
    : {};
  Object.assign(game, { archived: true, archivedAt: row.archived_at });
  delete game.joinUrl;
  snapshot.game = game;
  delete snapshot.joinUrl;

  if (snapshot.host && typeof snapshot.host === "object") {
    Object.assign(snapshot.host as Record<string, unknown>, {
      prompt: "This game has been closed by the host.",
      decisionPlayerId: undefined,
      legalActions: [],
      legalTargets: [],
      pendingDefense: undefined,
    });
  }
}

async function buildHostEnvelope(
  env: Env,
  row: GameRow,
  state: GameState,
  at: string,
  publicEvents: unknown[] = [],
  eventCursor = row.ledger_sequence,
  undoFrame: HostUndoFrame | undefined = currentUndoFrame(row, state),
  revision = row.public_revision,
  photos?: PhotoRevision[],
) {
  const history = await recentPublicEvents(env.DB, row.id);
  const current = publicEvents.map((event) => {
    const item = event && typeof event === "object" ? event as Record<string, unknown> : {};
    return { ...item, timestamp: item.timestamp ?? at };
  });
  const revisions = photos ?? await photoRevisions(env.DB, row.id);
  const snapshot = hostSnapshot(state, at, {
    joinUrl: joinUrl(env, state.code),
    recentEvents: [...history, ...current].slice(-20),
    photoRevisions: revisions,
  });
  applyArchiveProjection(row, snapshot);
  Object.assign(snapshot.host as Record<string, unknown>, {
    canUndo: Boolean(undoFrame),
    undoLabel: undoFrame ? `Undo the last ${undoFrame.actionLabel}` : undefined,
  });
  const publicBoard = {
    ...liveBoard(snapshot.publicBoard as Record<string, unknown>, revision, revisions, row.archived_at),
    eventCursor,
  };
  snapshot.publicBoard = publicBoard;
  snapshot.eventCursor = eventCursor;
  return {
    snapshot,
    publicBoard,
    publicEvents,
    eventCursor,
  };
}

function feedbackIsOpen(row: Pick<GameRow, "reveal_public" | "archived_at" | "phase">): boolean {
  return Boolean(row.reveal_public || (row.archived_at && row.phase !== "lobby"));
}

async function buildPlayerEnvelope(
  env: Env,
  row: GameRow,
  state: GameState,
  playerId: string,
  at: string,
  revision = row.public_revision,
  photos?: PhotoRevision[],
) {
  if (state.players[playerId]?.removedAt) {
    throw removedSeatError();
  }
  const feedback = await env.DB.prepare("SELECT 1 AS present FROM feedback WHERE game_id = ? AND player_id = ?")
    .bind(row.id, playerId)
    .first<{ present: number }>();
  const revisions = photos ?? await photoRevisions(env.DB, row.id);
  const snapshot = playerSnapshot(state, playerId, at, {
    photoRevisions: revisions,
    feedbackOpen: feedbackIsOpen(row),
    feedbackSubmitted: Boolean(feedback),
    joinUrl: joinUrl(env, state.code),
  });
  applyArchiveProjection(row, snapshot);
  snapshot.publicBoard = liveBoard(snapshot.publicBoard as Record<string, unknown>, revision, revisions, row.archived_at);
  return { snapshot, publicBoard: snapshot.publicBoard };
}

function publicEventPayload(
  gameId: string,
  commandId: string,
  startingSequence: number,
  events: Array<{ visibility: string; type: string; at: string; data: unknown }>,
) {
  return events.flatMap((event, index) => event.visibility === "public" ? [{
    id: `evt_${gameId}_${commandId}_${index + 1}`,
    sequence: startingSequence + index + 1,
    type: event.type,
    timestamp: event.at,
    data: event.data,
  }] : []);
}

function readExpectedGameVersion(body: Record<string, unknown>): number {
  const expectedVersion = Number(body.expectedGameVersion ?? body.expectedVersion);
  if (!Number.isSafeInteger(expectedVersion)) throw new HttpError(400, "expectedGameVersion is required.", "invalid_request");
  return expectedVersion;
}

function mapHostCommand(state: GameState, body: Record<string, unknown>): GameCommand {
  const commandId = requiredString(body.commandId, "commandId");
  const expectedVersion = readExpectedGameVersion(body);
  const type = requiredString(body.type, "type");
  const payload = body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
    ? body.payload as Record<string, unknown>
    : {};
  const base = { commandId, expectedVersion };
  switch (type) {
    case "RENAME_PLAYER":
      return { type, ...base, playerId: requiredString(payload.playerId, "playerId"), name: requiredString(payload.name, "player name") };
    case "RENAME_GIFT":
      return { type, ...base, giftId: requiredString(payload.giftId, "giftId"), name: requiredString(payload.name, "gift name") };
    case "REMOVE_PLAYER":
      return { type, ...base, playerId: requiredString(payload.playerId, "playerId") };
    case "SET_BOX_ASSIGNMENT": {
      const zonkColor = payload.zonkColor;
      if (zonkColor !== "red" && zonkColor !== "blue") {
        throw new HttpError(422, "Choose red or blue as the zonk Mystery Box.", "invalid_box_color");
      }
      return { type, ...base, zonkColor };
    }
    case "START_OPENING": return { type, ...base };
    case "CALL_OPENING": return { type, ...base };
    case "CONFIRM_OPENING":
      return {
        type,
        ...base,
        giftId: requiredString(payload.giftId, "giftId"),
        revealedName: requiredString(payload.revealedName ?? payload.name, "revealed gift name"),
      };
    case "START_ROUND_2": return { type, ...base };
    case "ROUND_2_TAKE":
    case "ROUND_2_SWAP":
      return { type: "ROUND_2_SWAP", ...base, targetGiftId: requiredString(payload.targetGiftId, "targetGiftId") };
    case "ROUND_2_PASS": return { type, ...base };
    case "START_ROUND_3": return { type, ...base };
    case "DRAW_ROUND_3": return { type, ...base };
    case "ROUND_3_TAKE": {
      const targetGiftId = requiredString(payload.targetGiftId, "targetGiftId");
      const holder = state.holderByGift[targetGiftId];
      if (!holder || holder.kind === "wrapped") throw new HttpError(422, "That gift is not a legal target.", "illegal_target");
      const target = holder.kind === "player"
        ? { kind: "player" as const, playerId: holder.playerId }
        : { kind: "host" as const, slotId: holder.slotId };
      return { type, ...base, target };
    }
    case "RESOLVE_DEFENSE": {
      const choiceText = requiredString(payload.choice, "choice").toLowerCase();
      const choice = choiceText === "lock" ? "lock" : choiceText === "allow" || choiceText === "allow_swap" || choiceText === "allow swap" ? "allow" : undefined;
      if (!choice) throw new HttpError(422, "Choose Lock or Allow swap.", "invalid_defense_choice");
      return { type, ...base, choice };
    }
    case "ROUND_3_PASS_LOCK":
    case "PASS_AND_LOCK": return { type: "PASS_AND_LOCK", ...base };
    case "ROUND_3_PASS_PLAY":
    case "PASS_AND_PLAY": return { type: "PASS_AND_PLAY", ...base };
    case "PAUSE_GAME": return { type, ...base };
    case "RESUME_GAME": return { type, ...base };
    case "REVEAL_BOXES": return { type, ...base };
    case "CHOOSE_HOST_PRIZE": {
      const slotId = requiredString(payload.slotId, "slotId");
      if (slotId !== "host-a" && slotId !== "host-b") throw new HttpError(422, "Choose host-a or host-b.", "invalid_host_slot");
      return { type, ...base, slotId };
    }
    case "RECORD_FALLBACK":
      return { type, ...base, disposition: requiredString(payload.disposition, "disposition") };
    case "SETTLE_PRIZE": {
      const disposition = requiredString(payload.disposition, "disposition");
      if (!state.settlement?.poolWinnerId) return { type: "RECORD_FALLBACK", ...base, disposition };
      const explicit = payload.slotId;
      let slotId: PrizeHostSlotId | undefined = explicit === "host-a" || explicit === "host-b" ? explicit : undefined;
      if (!slotId) {
        const normalized = disposition.toLocaleLowerCase("en-US");
        for (const candidate of ["host-a", "host-b"] as const) {
          const giftId = giftInHostSlot(state, candidate);
          const gift = giftId ? state.gifts[giftId] : undefined;
          const label = gift?.kind === "ordinary" ? gift.name : gift ? `${gift.color} mystery box` : candidate;
          if (normalized.includes(candidate) || (label && normalized.includes(label.toLocaleLowerCase("en-US")))) slotId = candidate;
        }
      }
      if (!slotId) throw new HttpError(422, "Choose one of the two host gifts by name.", "host_prize_required");
      return { type: "CHOOSE_HOST_PRIZE", ...base, slotId };
    }
    case "ANNOTATE_CORRECTION":
      return {
        type,
        ...base,
        originalEventId: requiredString(payload.originalEventId, "originalEventId"),
        note: requiredString(payload.note, "note"),
      };
    default: throw new HttpError(422, `Unsupported command: ${type}`, "unsupported_command");
  }
}

app.use("/api/*", async (c, next) => {
  const origin = c.req.header("Origin");
  if (origin && origin !== c.env.ALLOWED_ORIGIN) {
    return c.json({ code: "origin_not_allowed", message: "This frontend origin is not allowed." }, 403);
  }
  if (c.req.method === "OPTIONS") {
    c.header("Access-Control-Allow-Origin", c.env.ALLOWED_ORIGIN);
    c.header("Access-Control-Allow-Credentials", "true");
    c.header("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
    c.header("Access-Control-Allow-Headers", "Content-Type,X-CSRF-Token,Idempotency-Key");
    c.header("Access-Control-Expose-Headers", "X-CSRF-Token, Content-Disposition, ETag");
    c.header("Access-Control-Max-Age", "86400");
    c.header("Vary", "Origin");
    return c.body(null, 204);
  }
  await next();
  if (c.res.status === 101) return;
  c.header("Access-Control-Allow-Origin", c.env.ALLOWED_ORIGIN);
  c.header("Access-Control-Allow-Credentials", "true");
  c.header("Access-Control-Expose-Headers", "X-CSRF-Token, Content-Disposition, ETag");
  c.header("Vary", "Origin");
  c.header("Cache-Control", "no-store");
});

app.onError((error, c) => {
  if (error instanceof HttpError) {
    if (error.status === 429 && error.details && typeof error.details === "object") {
      const retry = (error.details as { retryAfterSeconds?: number }).retryAfterSeconds;
      if (retry) c.header("Retry-After", String(retry));
    }
    return c.json({ code: error.code, message: error.message, details: error.details }, error.status as 400);
  }
  if (error instanceof RuleError) {
    const status = /VERSION|CONFLICT|CLOSED|FROZEN/iu.test(error.code) ? 409 : 422;
    return c.json({ code: error.code.toLowerCase(), message: error.message, details: error.details }, status);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/unique constraint.*canonical_name/iu.test(message)) {
    return c.json({ code: "duplicate_name", message: "That display name is already in this game." }, 409);
  }
  console.error(error);
  return c.json({ code: "internal_error", message: "The server could not complete that request." }, 500);
});

app.get("/api/health", (c) => c.json({ ok: true, service: "ELEPHANT+ API", rulesVersion: c.env.RULES_VERSION ?? "1.0" }));

app.post("/api/host/login", async (c) => {
  const body = await jsonBody(c);
  const password = typeof body.password === "string" ? body.password : "";
  if (password.length === 0) throw new HttpError(400, "password is required.", "invalid_request");
  const at = now();
  const key = await loginKey(c.env, c.req.header("CF-Connecting-IP") ?? "local");
  await assertLoginAllowed(c.env, key, at);
  if (!(await verifyPassword(password, c.env.HOST_PASSWORD_VERIFIER, c.env.COOKIE_SECURE !== "false"))) {
    await recordLoginFailure(c.env, key, at);
    throw new HttpError(401, "The host password is incorrect.", "invalid_password");
  }
  await clearLoginFailures(c.env, key);
  const session = await makeSession("host", at);
  await persistSession(c.env, session);
  setSessionCookie(c, session);
  c.header("X-CSRF-Token", session.csrf);
  return c.json({ signedIn: true, csrfToken: session.csrf });
});

app.use("/api/host/*", requireRole("host"));

app.post("/api/host/logout", requireCsrf(), async (c) => {
  const gameId = c.req.query("game");
  const sessionId = c.get("auth").id;
  await revokeCurrentSession(c);
  if (gameId) revokeLiveSession(c.env, c.executionCtx, gameId, sessionId);
  return c.json({ signedOut: true });
});

app.post("/api/host/games", requireCsrf(), async (c) => {
  const body = await jsonBody(c);
  const commandId = requiredString(body.commandId, "commandId");
  const fingerprint = await requestFingerprint(body);
  const prior = await c.env.DB.prepare(
    `SELECT request_fingerprint, result_json FROM command_results
      WHERE command_id = ? AND actor_role = 'host' LIMIT 1`,
  ).bind(commandId).first<{ request_fingerprint: string; result_json: string }>();
  if (prior) {
    if (prior.request_fingerprint !== fingerprint) throw new HttpError(409, "That command ID was already used.", "command_reused");
    return c.json(JSON.parse(prior.result_json) as Record<string, unknown>);
  }
  const at = now();
  const auth = c.get("auth");
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const gameId = randomId("game");
    const code = randomCode();
    const seed = randomToken(32);
    const result = createGame({ gameId, code, commandId }, await engineContext(seed, commandId, at));
    const snapshot = hostSnapshot(result.state, at, {
      joinUrl: joinUrl(c.env, code),
      recentEvents: result.events.filter((event) => event.visibility === "public").map((event) => ({ type: event.type, timestamp: event.at, data: event.data })),
      photoRevisions: [],
    });
    const publicEvents = publicEventPayload(gameId, commandId, 0, result.events);
    const eventCursor = result.events.length;
    const publicBoard = { ...liveBoard(snapshot.publicBoard as Record<string, unknown>, 0, []), eventCursor };
    snapshot.publicBoard = publicBoard;
    snapshot.eventCursor = eventCursor;
    const response = { snapshot, publicBoard, publicEvents, eventCursor };
    try {
      await insertNewGame(c.env.DB, {
        state: result.state,
        events: result.events,
        commandId,
        fingerprint,
        actor: { role: "host", id: null, sessionId: auth.id },
        response,
        rngSeed: seed,
        config: {
          rulesVersion: result.state.rulesVersion,
          recoveryMinutes: 30,
          boxAssignmentMode: "host-manual",
        },
        now: at,
      });
      c.header("X-CSRF-Token", auth.csrfToken);
      return c.json(response, 201);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/unique/iu.test(message)) {
        const receipt = await c.env.DB.prepare(
          `SELECT request_fingerprint, result_json FROM command_results
            WHERE command_id = ? AND actor_role = 'host' LIMIT 1`,
        ).bind(commandId).first<{ request_fingerprint: string; result_json: string }>();
        if (receipt) {
          if (receipt.request_fingerprint !== fingerprint) throw new HttpError(409, "That command ID was already used.", "command_reused");
          return c.json(JSON.parse(receipt.result_json) as Record<string, unknown>);
        }
        if (attempt < 5) continue;
      }
      throw error;
    }
  }
  throw new HttpError(503, "A unique game code could not be allocated.", "code_allocation_failed");
});

app.post("/api/host/games/:game/close-and-new", requireCsrf(), async (c) => {
  const body = await jsonBody(c);
  const commandId = requiredString(body.commandId, "commandId");
  if (body.confirmation !== "New Game") {
    throw new HttpError(422, 'Type "New Game" exactly to close this game.', "confirmation_required");
  }
  const fingerprint = await requestFingerprint(body);
  let archivedRow = await resolveGame(c.env.DB, c.req.param("game"));
  const prior = await getStoredCommand(c.env.DB, archivedRow.id, commandId);
  if (prior) {
    if (prior.request_fingerprint !== fingerprint) {
      throw new HttpError(409, "That command ID was already used for a different request.", "command_reused");
    }
    return c.json(JSON.parse(prior.result_json) as Record<string, unknown>, prior.http_status as 201);
  }
  const usedElsewhere = await c.env.DB.prepare(
    "SELECT request_fingerprint, result_json, http_status FROM command_results WHERE command_id = ? AND actor_role = 'host' LIMIT 1",
  ).bind(commandId).first<{ request_fingerprint: string; result_json: string; http_status: number }>();
  if (usedElsewhere) {
    if (usedElsewhere.request_fingerprint !== fingerprint) {
      throw new HttpError(409, "That command ID was already used for another host action.", "command_reused");
    }
    return c.json(JSON.parse(usedElsewhere.result_json) as Record<string, unknown>, usedElsewhere.http_status as 201);
  }
  assertGameActive(archivedRow);

  const at = now();
  const auth = c.get("auth");
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const gameId = randomId("game");
    const code = randomCode();
    const seed = randomToken(32);
    const result = createGame({ gameId, code, commandId }, await engineContext(seed, commandId, at));
    const snapshot = hostSnapshot(result.state, at, {
      joinUrl: joinUrl(c.env, code),
      recentEvents: result.events
        .filter((event) => event.visibility === "public")
        .map((event) => ({ type: event.type, timestamp: event.at, data: event.data })),
      photoRevisions: [],
    });
    const publicEvents = publicEventPayload(gameId, commandId, 0, result.events);
    const eventCursor = result.events.length;
    const publicBoard = { ...liveBoard(snapshot.publicBoard as Record<string, unknown>, 0, []), eventCursor };
    snapshot.publicBoard = publicBoard;
    snapshot.eventCursor = eventCursor;
    const response = {
      snapshot,
      publicBoard,
      publicEvents,
      eventCursor,
      archivedGameId: archivedRow.id,
      archivedAt: at,
      archivedEventCursor: archivedRow.ledger_sequence + 1,
    };
    try {
      const committed = await withLiveCommit(c.env, c.executionCtx, archivedRow.id, deadline => archiveAndCreateGame(c.env.DB, {
        archivedRow,
        state: result.state,
        events: result.events,
        commandId,
        fingerprint,
        actor: { role: "host", id: null, sessionId: auth.id },
        response,
        rngSeed: seed,
        config: {
          rulesVersion: result.state.rulesVersion,
          recoveryMinutes: 30,
          boxAssignmentMode: "host-manual",
        },
        now: at,
        deadline,
      }));
      if (committed) {
        c.header("X-CSRF-Token", auth.csrfToken);
        return c.json(response, 201);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/unique/iu.test(message) || attempt === 5) throw error;
    }

    const duplicate = await getStoredCommand(c.env.DB, archivedRow.id, commandId);
    if (duplicate) {
      if (duplicate.request_fingerprint !== fingerprint) {
        throw new HttpError(409, "That command ID was already used for a different request.", "command_reused");
      }
      return c.json(JSON.parse(duplicate.result_json) as Record<string, unknown>, duplicate.http_status as 201);
    }
    const current = await getGameById(c.env.DB, archivedRow.id);
    if (!current) throw new HttpError(404, "Game not found.", "game_not_found");
    if (current.archived_at) {
      throw new HttpError(409, "This game was already closed by the host.", "game_archived", {
        archivedAt: current.archived_at,
      });
    }
    archivedRow = current;
  }
  throw new HttpError(409, "The game kept changing while it was closed. Refresh and try again.", "version_conflict");
});

app.get("/api/host/games/:game/snapshot", async (c) => {
  const row = await resolveGame(c.env.DB, c.req.param("game"));
  const view = await readGameView(c.env.DB, row.id, true);
  if (!view) throw new HttpError(404, "Game not found.", "game_not_found");
  const response = await buildHostEnvelope(c.env, view.row, view.state, new Date(view.observedAtMs).toISOString(),
    [], view.row.ledger_sequence, currentUndoFrame(view.row, view.state), view.row.public_revision, view.photos);
  c.header("X-CSRF-Token", c.get("auth").csrfToken);
  return c.json(response);
});

app.get("/api/host/games/:game/live", async (c) => {
  const row = await resolveGame(c.env.DB, c.req.param("game"));
  return connectLive(c.env, row, c.get("auth"), c.req.raw);
});

app.post("/api/host/games/:game/box-setup", requireCsrf(), async (c) => {
  const row = await resolveGame(c.env.DB, c.req.param("game"));
  assertGameActive(row);
  const state = await hydrateState(c.env.DB, row);
  if (state.phase !== "lobby" && state.phase !== "opening") {
    throw new HttpError(409, "Mystery Box setup is available only before trading begins.", "box_setup_closed");
  }
  c.header("Cache-Control", "no-store");
  c.header("X-CSRF-Token", c.get("auth").csrfToken);
  return c.json(state.boxContents
    ? { assigned: true, contents: { red: state.boxContents.red, blue: state.boxContents.blue } }
    : { assigned: false });
});

app.post("/api/host/games/:game/commands", requireCsrf(), async (c) => {
  const body = await jsonBody(c);
  const commandId = requiredString(body.commandId, "commandId");
  const fingerprint = await requestFingerprint(body);
  let row = await resolveGame(c.env.DB, c.req.param("game"));
  const stored = await getStoredCommand(c.env.DB, row.id, commandId);
  if (stored) {
    if (stored.request_fingerprint !== fingerprint) throw new HttpError(409, "That command ID was already used.", "command_reused");
    return c.json(JSON.parse(stored.result_json) as Record<string, unknown>, stored.http_status as 200);
  }
  assertGameActive(row);
  const usedElsewhere = await c.env.DB.prepare(
    "SELECT game_id, request_fingerprint FROM command_results WHERE command_id = ? AND actor_role = 'host' LIMIT 1",
  ).bind(commandId).first<{ game_id: string; request_fingerprint: string }>();
  if (usedElsewhere) throw new HttpError(409, "That command ID was already used for another host action.", "command_reused");
  const auth = c.get("auth");
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const state = await hydrateState(c.env.DB, row);
    const at = now();
    const context = await engineContext(row.rng_seed, commandId, at);
    const command = body.type === "UNDO_LAST_HOST_ACTION" ? undefined : mapHostCommand(state, body);
    const result = command
      ? applyGameCommand(state, command, context)
      : undoLastHostAction(state, { commandId, expectedVersion: readExpectedGameVersion(body) }, currentUndoFrame(row, state), context);
    const undoFrame = command && recordUndoFrame(command, state, result.events);
    const publicEvents = publicEventPayload(row.id, commandId, row.ledger_sequence, result.events);
    const eventCursor = row.ledger_sequence + result.events.length;
    const response = await buildHostEnvelope(c.env, row, result.state, at, publicEvents, eventCursor, undoFrame, row.public_revision + 1);
    const committed = await withLiveCommit(c.env, c.executionCtx, row.id, deadline => commitMainMutation(c.env.DB, {
      row,
      previousState: state,
      state: result.state,
      events: result.events,
      commandId,
      fingerprint,
      actor: { role: "host", id: null, sessionId: auth.id },
      response,
      now: at,
      undoFrame,
      deadline,
    }));
    if (committed) {
      c.header("X-CSRF-Token", auth.csrfToken);
      return c.json(response);
    }
    const duplicate = await getStoredCommand(c.env.DB, row.id, commandId);
    if (duplicate?.request_fingerprint === fingerprint) {
      return c.json(JSON.parse(duplicate.result_json) as Record<string, unknown>);
    }
    const current = await getGameById(c.env.DB, row.id);
    if (current?.archived_at) assertGameActive(current);
    if (current && current.version === row.version
      && (current.ledger_sequence !== row.ledger_sequence || current.public_revision !== row.public_revision) && attempt < 3) {
      row = current;
      continue;
    }
    throw new HttpError(409, "The game changed. Refresh before recording this answer.", "version_conflict", { currentVersion: current?.version });
  }
  throw new HttpError(409, "The game kept changing while the answer was recorded. Refresh and try again.", "version_conflict");
});

app.post("/api/host/games/:game/players/:player/recovery-links", requireCsrf(), async (c) => {
  const body = await jsonBody(c);
  const commandId = requiredString(body.commandId, "commandId");
  const row = await resolveGame(c.env.DB, c.req.param("game"));
  assertGameActive(row);
  const player = await getPlayer(c.env.DB, row.id, c.req.param("player"));
  if (!player || player.status === "removed") throw new HttpError(404, "Player not found.", "player_not_found");
  const [code, characterCode, legacyToken] = await Promise.all([
    deriveRejoinCode(row.rng_seed, player.id, commandId),
    deriveCharacterRejoinCode(row.rng_seed, player.id, commandId),
    hmacDigest(row.rng_seed, `recovery:${player.id}:${commandId}`),
  ]);
  const [digest, characterDigest, legacyDigest] = await Promise.all([
    recoveryCredentialDigest(row.id, code),
    recoveryCredentialDigest(row.id, characterCode),
    sha256(legacyToken),
  ]);
  const issuanceEventId = `evt_${row.id}_${commandId}_1`;
  const at = now();
  const findIssuedRecovery = () => c.env.DB.prepare(
    `SELECT token_digest, expires_at, consumed_at, revoked_at FROM recovery_tokens
      WHERE game_id = ? AND player_id = ? AND (
        token_digest IN (?, ?)
        OR (token_digest = ? AND EXISTS (
          SELECT 1 FROM events WHERE id = ? AND game_id = recovery_tokens.game_id
            AND type = 'RECOVERY_LINK_ISSUED' AND affected_player_id = recovery_tokens.player_id
        ))
      )`,
  ).bind(row.id, player.id, characterDigest, legacyDigest, digest, issuanceEventId).first<{
    token_digest: string; expires_at: string; consumed_at: string | null; revoked_at: string | null;
  }>();
  let existing = await findIssuedRecovery();
  let expiresAt = existing?.expires_at ?? new Date(Date.parse(at) + 30 * 60 * 1000).toISOString();
  if (!existing) {
    const auth = c.get("auth");
    const nextSequence = row.ledger_sequence + 1;
    const statements = [
      c.env.DB.prepare(
        `UPDATE games SET ledger_sequence = ledger_sequence + 1, last_command_id = ?, updated_at = ?
          WHERE id = ? AND archived_at IS NULL AND ledger_sequence = ?
            AND NOT EXISTS (SELECT 1 FROM recovery_tokens WHERE token_digest = ?)
            AND NOT EXISTS (SELECT 1 FROM events WHERE id = ?)
            AND EXISTS (SELECT 1 FROM players WHERE game_id = ? AND id = ? AND status <> 'removed')`,
      ).bind(commandId, at, row.id, row.ledger_sequence, digest, issuanceEventId, row.id, player.id),
      c.env.DB.prepare(
        `UPDATE recovery_tokens SET revoked_at = ?
          WHERE game_id = ? AND player_id = ? AND consumed_at IS NULL AND revoked_at IS NULL
            AND EXISTS (SELECT 1 FROM games WHERE id = ? AND last_command_id = ? AND ledger_sequence = ? AND archived_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM events WHERE id = ?)
            AND NOT EXISTS (SELECT 1 FROM recovery_tokens WHERE token_digest = ?)`,
      ).bind(at, row.id, player.id, row.id, commandId, nextSequence, issuanceEventId, digest),
      c.env.DB.prepare(
        `INSERT INTO recovery_tokens
         (token_digest, game_id, player_id, generation, created_at, expires_at, consumed_at, consumed_by_session_id, revoked_at)
         SELECT ?, ?, ?, ?, ?, ?, NULL, NULL, NULL
           WHERE EXISTS (SELECT 1 FROM games WHERE id = ? AND last_command_id = ? AND ledger_sequence = ? AND archived_at IS NULL)
             AND NOT EXISTS (SELECT 1 FROM events WHERE id = ?)
             AND NOT EXISTS (SELECT 1 FROM recovery_tokens WHERE token_digest = ?)`,
      ).bind(digest, row.id, player.id, player.session_generation + 1, at, expiresAt, row.id, commandId, nextSequence, issuanceEventId, digest),
      c.env.DB.prepare(
        `INSERT INTO events
         (id, game_id, sequence, timestamp, type, visibility, command_id, rules_version,
          phase, entered_by, affected_player_id, data_json, principal_json,
          affected_player_ids_json, affected_gift_ids_json, private_player_id)
         SELECT ?, id, ledger_sequence, ?, 'RECOVERY_LINK_ISSUED', 'host', ?, rules_version,
                phase, ?, ?, json_object('playerId', ?, 'expiresAt', ?),
                json_object('role', 'host'), ?, '[]', NULL
           FROM games WHERE id = ? AND last_command_id = ? AND ledger_sequence = ?
             AND NOT EXISTS (SELECT 1 FROM events WHERE id = ?)`,
      ).bind(
        issuanceEventId, at, commandId, auth.id, player.id, player.id, expiresAt,
        JSON.stringify([player.id]), row.id, commandId, nextSequence, issuanceEventId,
      ),
    ];
    const issued = await c.env.DB.batch(statements);
    if (Number(issued[0]?.meta.changes ?? 0) !== 1) {
      const current = await getGameById(c.env.DB, row.id);
      if (current?.archived_at) assertGameActive(current);
      existing = await findIssuedRecovery();
      if (!existing) {
        const occupied = await c.env.DB.prepare("SELECT 1 FROM recovery_tokens WHERE token_digest = ?").bind(digest).first();
        if (occupied) throw new HttpError(409, "This rejoin code is already in use. Create a new code.", "rejoin_code_collision");
        throw new HttpError(409, "The game changed. Refresh before issuing a rejoin code.", "version_conflict");
      }
      expiresAt = existing.expires_at;
    }
  }
  if (existing && (existing.consumed_at || existing.revoked_at || existing.expires_at <= at)) {
    throw new HttpError(410, "That rejoin code is no longer active. Issue a new one.", "recovery_unavailable");
  }
  if (existing?.token_digest === legacyDigest) return c.json({ recoveryUrl: legacyRecoveryUrl(c.env, row.code, legacyToken), expiresAt });
  const issuedCode = existing?.token_digest === characterDigest ? characterCode : code;
  return c.json({ recoveryUrl: shortRecoveryUrl(c.env.PUBLIC_APP_URL, row.code, issuedCode), recoveryCode: formatRejoinCode(issuedCode), expiresAt });
});

app.get("/api/host/games/:game/export", async (c) => {
  const row = await resolveGame(c.env.DB, c.req.param("game"));
  if (row.phase !== "finished" && !row.archived_at) {
    throw new HttpError(409, "The game export is available after settlement or after the game is closed.", "export_not_ready");
  }
  c.header("Content-Disposition", `attachment; filename="elephant-plus-${row.code}.json"`);
  c.header("X-CSRF-Token", c.get("auth").csrfToken);
  return c.json(await buildGameExport(c.env.DB, row.id));
});

app.post("/api/player/games/:code/join", async (c) => {
  const body = await jsonBody(c);
  const commandId = requiredString(body.commandId, "commandId");
  const displayName = requiredString(body.displayName ?? body.name, "name");
  const pronouns = requiredString(body.pronouns, "pronouns");
  const joinNonce = requiredString(body.joinNonce, "joinNonce");
  const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  const thirtyTwoByteHex = /^[0-9a-f]{64}$/iu;
  if (!uuidV4.test(joinNonce) && !thirtyTwoByteHex.test(joinNonce)) {
    throw new HttpError(400, "joinNonce must be a UUIDv4 or 32 random bytes encoded as hex.", "invalid_join_nonce");
  }
  const fingerprint = await requestFingerprint({ commandId, displayName, pronouns, joinNonce });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const row = await getGameByCode(c.env.DB, c.req.param("code"));
    if (!row) throw new HttpError(404, "Game not found.", "game_not_found");
    assertGameActive(row);
    const stored = await getStoredCommand(c.env.DB, row.id, commandId);
    if (stored) {
      if (stored.request_fingerprint !== fingerprint) throw new HttpError(409, "That command ID was already used.", "command_reused");
      const response = JSON.parse(stored.result_json) as Record<string, unknown>;
      const snapshot = (response.snapshot ?? {}) as Record<string, unknown>;
      const playerView = (snapshot.player ?? {}) as Record<string, unknown>;
      const playerId = requiredString(playerView.playerId, "stored playerId");
      const player = await getPlayer(c.env.DB, row.id, playerId);
      if (player?.status === "removed") throw removedSeatError();
      const token = await hmacDigest(row.rng_seed, `join-session:${commandId}:${joinNonce}`);
      const csrf = await hmacDigest(row.rng_seed, `join-csrf:${commandId}:${joinNonce}`);
      const session = await makeSession("player", now(), row.id, playerId, 1, { token, csrf });
      setSessionCookie(c, session);
      c.header("X-CSRF-Token", csrf);
      return c.json({ ...response, csrfToken: csrf });
    }
    const previous = await hydrateState(c.env.DB, row);
    const at = now();
    const result = joinPlayer(previous, { commandId, displayName, pronouns }, await engineContext(row.rng_seed, commandId, at));
    const playerId = result.state.playerOrder.find((id) => !previous.players[id]);
    if (!playerId) throw new HttpError(500, "The joined seat could not be identified.", "join_failed");
    const token = await hmacDigest(row.rng_seed, `join-session:${commandId}:${joinNonce}`);
    const csrf = await hmacDigest(row.rng_seed, `join-csrf:${commandId}:${joinNonce}`);
    const session = await makeSession("player", at, row.id, playerId, 1, { token, csrf });
    const response = await buildPlayerEnvelope(c.env, row, result.state, playerId, at, row.public_revision + 1);
    const committed = await withLiveCommit(c.env, c.executionCtx, row.id, deadline => commitMainMutation(c.env.DB, {
      row,
      previousState: previous,
      state: result.state,
      events: result.events,
      commandId,
      fingerprint,
      actor: { role: "player", id: playerId, sessionId: session.id },
      response,
      now: at,
      deadline,
      extraStatements: [conditionalSessionInsert(c.env.DB, row.id, commandId, fingerprint, {
        id: session.id,
        tokenDigest: session.tokenDigest,
        role: "player",
        playerId,
        generation: 1,
        csrf: session.csrf,
        csrfDigest: session.csrfDigest,
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
      })],
    }));
    if (!committed) continue;
    setSessionCookie(c, session);
    c.header("X-CSRF-Token", csrf);
    return c.json({ ...response, csrfToken: csrf }, 201);
  }
  throw new HttpError(409, "The roster changed while you joined. Try once more.", "join_conflict");
});

app.post("/api/player/recover", async (c) => {
  const body = await jsonBody(c);
  const code = requiredString(body.gameCode ?? body.code, "gameCode");
  const credential = requiredString(body.token ?? body.recoveryCode, "rejoin code");
  const row = await getGameByCode(c.env.DB, code);
  if (!row) throw new HttpError(404, "Game not found.", "game_not_found");
  assertGameActive(row);
  const digest = await recoveryCredentialDigest(row.id, credential);
  const recovery = await c.env.DB.prepare(
    `SELECT player_id, generation, expires_at FROM recovery_tokens
      WHERE token_digest = ? AND game_id = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
  ).bind(digest, row.id, now()).first<{ player_id: string; generation: number; expires_at: string }>();
  if (!recovery) throw new HttpError(410, "That rejoin code or link is invalid, expired, or already used. Ask the host for a fresh one.", "recovery_unavailable");
  const at = now();
  const session = await makeSession("player", at, row.id, recovery.player_id, recovery.generation);
  const commandId = `recover_${session.id}`;
  const batch = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE recovery_tokens SET consumed_at = ?, consumed_by_session_id = ?
        WHERE token_digest = ? AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > ?
          AND EXISTS (SELECT 1 FROM games WHERE id = ? AND archived_at IS NULL)
          AND EXISTS (SELECT 1 FROM players WHERE game_id = recovery_tokens.game_id AND id = recovery_tokens.player_id AND status <> 'removed')`,
    ).bind(at, session.id, digest, at, row.id),
    c.env.DB.prepare(
      `UPDATE players SET session_generation = ?, updated_at = ?
        WHERE game_id = ? AND id = ?
          AND EXISTS (SELECT 1 FROM recovery_tokens WHERE token_digest = ? AND consumed_by_session_id = ?)`,
    ).bind(recovery.generation, at, row.id, recovery.player_id, digest, session.id),
    c.env.DB.prepare(
      `UPDATE auth_sessions SET revoked_at = ? WHERE game_id = ? AND player_id = ? AND role = 'player' AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM recovery_tokens WHERE token_digest = ? AND consumed_by_session_id = ?) RETURNING id`,
    ).bind(at, row.id, recovery.player_id, digest, session.id),
    c.env.DB.prepare(
      `INSERT INTO auth_sessions
       (id, token_digest, role, game_id, player_id, session_generation, csrf_token, csrf_digest,
        created_at, expires_at, last_seen_at, revoked_at)
       SELECT ?, ?, 'player', ?, ?, ?, ?, ?, ?, ?, ?, NULL
        WHERE EXISTS (SELECT 1 FROM recovery_tokens WHERE token_digest = ? AND consumed_by_session_id = ?)`,
    ).bind(session.id, session.tokenDigest, row.id, recovery.player_id, recovery.generation, session.csrf, session.csrfDigest, at, session.expiresAt, at, digest, session.id),
    c.env.DB.prepare(
      `UPDATE games SET ledger_sequence = ledger_sequence + 1, last_command_id = ?, updated_at = ?
        WHERE id = ? AND EXISTS (SELECT 1 FROM recovery_tokens WHERE token_digest = ? AND consumed_by_session_id = ?)`,
    ).bind(commandId, at, row.id, digest, session.id),
    c.env.DB.prepare(
      `INSERT INTO events
       (id, game_id, sequence, timestamp, type, visibility, command_id, rules_version,
        phase, entered_by, affected_player_id, data_json, principal_json,
        affected_player_ids_json, affected_gift_ids_json, private_player_id)
       SELECT ?, id, ledger_sequence, ?, 'PLAYER_RECOVERED', 'host', ?, rules_version,
              phase, ?, ?, json_object('playerId', ?),
              json_object('role', 'player', 'playerId', ?), ?, '[]', ?
         FROM games WHERE id = ? AND last_command_id = ?`,
    ).bind(
      `evt_${row.id}_${commandId}_1`, at, commandId, session.id, recovery.player_id, recovery.player_id,
      recovery.player_id, JSON.stringify([recovery.player_id]), recovery.player_id, row.id, commandId,
    ),
  ]);
  if (Number(batch[0]?.meta.changes ?? 0) !== 1) {
    const current = await getGameById(c.env.DB, row.id);
    if (current?.archived_at) assertGameActive(current);
    throw new HttpError(410, "That recovery link was already used.", "recovery_used");
  }
  for (const revoked of (batch[2]?.results ?? []) as { id: string }[]) {
    revokeLiveSession(c.env, c.executionCtx, row.id, revoked.id);
  }
  const view = await readGameView(c.env.DB, row.id, true);
  if (!view) throw new HttpError(404, "Game not found.", "game_not_found");
  const response = await buildPlayerEnvelope(c.env, view.row, view.state, recovery.player_id,
    new Date(view.observedAtMs).toISOString(), view.row.public_revision, view.photos);
  setSessionCookie(c, session);
  c.header("X-CSRF-Token", session.csrf);
  return c.json({ ...response, csrfToken: session.csrf });
});

app.get("/api/player/games/:code/snapshot", async (c) => {
  const row = await getGameByCode(c.env.DB, c.req.param("code"));
  if (!row) throw new HttpError(404, "Game not found.", "game_not_found");
  const auth = await readSession(c, "player", { id: row.id });
  if (!auth?.playerId || auth.gameId !== row.id) {
    if (row.roster_frozen && !row.archived_at) {
      throw new HttpError(401, "This game has started. Ask the host for a rejoin link or code.", "rejoin_required");
    }
    assertGameActive(row);
    throw new HttpError(401, "Sign in is required.", "not_authenticated");
  }
  const view = await readGameView(c.env.DB, row.id, true);
  if (!view) throw new HttpError(404, "Game not found.", "game_not_found");
  const response = await buildPlayerEnvelope(c.env, view.row, view.state, auth.playerId,
    new Date(view.observedAtMs).toISOString(), view.row.public_revision, view.photos);
  c.header("X-CSRF-Token", auth.csrfToken);
  return c.json(response);
});

app.use("/api/player/games/:code/*", requireRole("player"));

app.get("/api/player/games/:code/live", async (c) => {
  const row = await getGameByCode(c.env.DB, c.req.param("code"));
  if (!row) throw new HttpError(404, "Game not found.", "game_not_found");
  const auth = c.get("auth");
  assertSessionGame(auth, row.id);
  return connectLive(c.env, row, auth, c.req.raw);
});

app.put("/api/player/games/:code/pool/:slot", requireCsrf(), async (c) => {
  const body = await jsonBody(c);
  const row = await getGameByCode(c.env.DB, c.req.param("code"));
  if (!row) throw new HttpError(404, "Game not found.", "game_not_found");
  assertGameActive(row);
  const auth = c.get("auth");
  assertSessionGame(auth, row.id);
  if (!auth.playerId) throw new HttpError(401, "The player seat is missing.", "not_authenticated");
  const player = await getPlayer(c.env.DB, row.id, auth.playerId);
  if (!player) throw new HttpError(404, "Player not found.", "player_not_found");
  if (player.status === "removed") throw removedSeatError();
  const commandId = requiredString(body.commandId, "commandId");
  const targetPlayerId = body.targetPlayerId === null || body.targetPlayerId === "" ? null : requiredString(body.targetPlayerId, "targetPlayerId");
  const save = await savePoolPick(c.env.DB, {
    row,
    player,
    slotIndex: Number(c.req.param("slot")),
    targetPlayerId,
    commandId,
    fingerprint: await requestFingerprint(body),
    sessionId: auth.id,
    now: now(),
  }, write => withLiveCommit(c.env, c.executionCtx, row.id, write));
  const view = await readGameView(c.env.DB, row.id, true);
  if (!view) throw new HttpError(404, "Game not found.", "game_not_found");
  const response = await buildPlayerEnvelope(c.env, view.row, view.state, auth.playerId,
    new Date(view.observedAtMs).toISOString(), view.row.public_revision, view.photos);
  c.header("X-CSRF-Token", auth.csrfToken);
  return c.json({ ...response, poolSave: save });
});

const satisfaction = new Set(["very_happy", "somewhat_happy", "neutral", "somewhat_unhappy", "very_unhappy"]);
const engagement = new Set(["very_engaged", "somewhat_engaged", "neutral", "somewhat_disengaged", "very_disengaged", "dont_remember"]);
const poolInterest = new Set(["much_more", "little_more", "no_difference", "little_less", "much_less", "didnt_play"]);

function sanitizedFeedbackAnswers(value: unknown): Record<string, string> {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const result: Record<string, string> = {};
  const choice = (key: string, allowed: Set<string>) => {
    const answer = source[key];
    if (answer === undefined || answer === "") return;
    if (typeof answer !== "string" || !allowed.has(answer)) {
      throw new HttpError(422, `Invalid answer for ${key}.`, "invalid_feedback");
    }
    result[key] = answer;
  };
  choice("satisfaction", satisfaction);
  choice("engagement", engagement);
  choice("poolInterest", poolInterest);
  const comment = source.comment;
  if (comment !== undefined && comment !== "") {
    if (typeof comment !== "string") {
      throw new HttpError(422, "Invalid answer for comment.", "invalid_feedback");
    }
    if (comment.length > 2_000) {
      throw new HttpError(422, "Feedback text is limited to 2,000 characters.", "feedback_too_long");
    }
    result.comment = comment;
  }
  return result;
}

app.post("/api/player/games/:code/feedback", requireCsrf(), async (c) => {
  const body = await jsonBody(c);
  const row = await getGameByCode(c.env.DB, c.req.param("code"));
  if (!row) throw new HttpError(404, "Game not found.", "game_not_found");
  const auth = c.get("auth");
  assertSessionGame(auth, row.id);
  if (!auth.playerId) throw new HttpError(401, "The player seat is missing.", "not_authenticated");
  if (!feedbackIsOpen(row)) throw new HttpError(409, "Feedback opens after the reveal or when the host ends the exchange.", "feedback_not_open");
  const commandId = requiredString(body.commandId, "commandId");
  const answersJson = JSON.stringify(sanitizedFeedbackAnswers(body.answers));
  const surveyVersion = body.surveyVersion === undefined
    ? "1"
    : requiredString(body.surveyVersion, "surveyVersion");
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO feedback
       (game_id, player_id, survey_version, answers_json, command_id, submitted_at)
     SELECT ?, ?, ?, ?, ?, ? FROM games WHERE id = ?
       AND (reveal_public = 1 OR (archived_at IS NOT NULL AND phase <> 'lobby'))
       AND EXISTS (SELECT 1 FROM players WHERE game_id = games.id AND id = ? AND status <> 'removed')`,
  ).bind(row.id, auth.playerId, surveyVersion, answersJson, commandId, now(), row.id, auth.playerId).run();
  const stored = await c.env.DB.prepare(
    `SELECT player_id, survey_version, answers_json, command_id
       FROM feedback
      WHERE game_id = ? AND (player_id = ? OR command_id = ?)`,
  ).bind(row.id, auth.playerId, commandId).first<{
    player_id: string;
    survey_version: string;
    answers_json: string;
    command_id: string;
  }>();
  if (!stored) {
    if ((await getPlayer(c.env.DB, row.id, auth.playerId))?.status === "removed") throw removedSeatError();
    throw new HttpError(409, "Feedback could not be saved; refresh and try again.", "feedback_conflict");
  }
  if (stored.player_id !== auth.playerId || stored.command_id !== commandId) {
    throw new HttpError(409, "Feedback was already submitted.", "feedback_already_submitted");
  }
  if (stored.survey_version !== surveyVersion || stored.answers_json !== answersJson) {
    throw new HttpError(409, "That feedback command was already used with different answers.", "idempotency_conflict");
  }
  const current = await getGameById(c.env.DB, row.id);
  if (!current) throw new HttpError(404, "Game not found.", "game_not_found");
  const state = await hydrateState(c.env.DB, current);
  const response = await buildPlayerEnvelope(c.env, current, state, auth.playerId, now());
  c.header("X-CSRF-Token", auth.csrfToken);
  return c.json(response);
});

async function authorizePhotoUpload(c: Parameters<typeof app.fetch>[0] extends never ? never : any, kind: PhotoKind, subjectId: string) {
  const row = await getGameByCode(c.env.DB, c.req.param("code"));
  if (!row) throw new HttpError(404, "Game not found.", "game_not_found");
  assertGameActive(row);
  const auth = c.get("auth") as Variables["auth"];
  assertSessionGame(auth, row.id);
  if (!auth.playerId) throw new HttpError(401, "The player seat is missing.", "not_authenticated");
  if (kind === "player" && subjectId !== auth.playerId) throw new HttpError(403, "You may update only your own photo.", "photo_forbidden");
  if (kind === "gift") {
    const state = await hydrateState(c.env.DB, row);
    if (heldGiftForPhoto(state, auth.playerId)?.id !== subjectId) {
      throw new HttpError(403, "You can only add a photo of the opened gift you’re holding.", "photo_forbidden");
    }
  }
  return { row, auth };
}

app.put("/api/player/games/:code/photo", requireCsrf(), bodyLimit({
  maxSize: MAX_PROFILE_GIF_BYTES,
  onError: () => { throw new HttpError(413, "Profile GIFs must be no larger than 256 KiB.", "photo_too_large"); },
}), async (c) => {
  const auth = c.get("auth");
  if (!auth.playerId) throw new HttpError(401, "The player seat is missing.", "not_authenticated");
  const { row } = await authorizePhotoUpload(c, "player", auth.playerId);
  const contentType = c.req.header("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "image/jpeg" && contentType !== PROFILE_GIF_MIME) {
    throw new HttpError(415, "Upload a JPEG photo or a GIF.", "invalid_photo_format");
  }
  const playerId = auth.playerId;
  const bytes = await c.req.arrayBuffer();
  return c.json(await withLiveCommit(c.env, c.executionCtx, row.id, deadline =>
    storePhoto(c.env.DB, row.id, "player", playerId, playerId, bytes, now(), contentType, deadline)));
});

app.delete("/api/player/games/:code/photo", requireCsrf(), async (c) => {
  const auth = c.get("auth");
  if (!auth.playerId) throw new HttpError(401, "The player seat is missing.", "not_authenticated");
  const { row } = await authorizePhotoUpload(c, "player", auth.playerId);
  const playerId = auth.playerId;
  const revision = await withLiveCommit(c.env, c.executionCtx, row.id, deadline =>
    removePhoto(c.env.DB, row.id, "player", playerId, playerId, now(), deadline));
  return c.json({ removed: true, revision });
});

app.put("/api/player/games/:code/gifts/:gift/photo", requireCsrf(), async (c) => {
  const giftId = c.req.param("gift");
  const { row, auth } = await authorizePhotoUpload(c, "gift", giftId);
  if (!auth.playerId) throw new HttpError(401, "The player seat is missing.", "not_authenticated");
  if (!c.req.header("Content-Type")?.toLowerCase().startsWith("image/jpeg")) throw new HttpError(415, "Upload a JPEG photo.", "invalid_jpeg");
  const playerId = auth.playerId;
  const bytes = await c.req.arrayBuffer();
  return c.json(await withLiveCommit(c.env, c.executionCtx, row.id, deadline =>
    addGiftPhoto(c.env.DB, row.id, giftId, playerId, bytes, now(), deadline)));
});

app.get("/api/photos/:kind/:subject", async (c) => {
  const kindParam = c.req.param("kind");
  const kind: PhotoKind = kindParam === "players" || kindParam === "player" ? "player" : kindParam === "gifts" || kindParam === "gift" ? "gift" : (() => { throw new HttpError(404, "Photo not found.", "photo_not_found"); })();
  const subjectId = c.req.param("subject");
  const gameId = requiredString(c.req.query("game"), "game");
  const role = c.req.query("role");
  if (role !== "host" && role !== "player") {
    throw new HttpError(400, "role must be host or player.", "invalid_request");
  }
  const session = await readSession(c, role, { id: gameId });
  if (!session) throw new HttpError(401, "Sign in is required.", "not_authenticated");
  if (role === "player" && session.gameId !== gameId) {
    throw new HttpError(404, "Photo not found.", "photo_not_found");
  }
  if (!(await getGameById(c.env.DB, gameId))) throw new HttpError(404, "Photo not found.", "photo_not_found");
  const photo = await readPhoto(c.env.DB, gameId, kind, subjectId);
  const etag = `"photo-${photo.revision}"`;
  if (c.req.header("If-None-Match") === etag) return c.body(null, 304);
  return new Response(photo.bytes, {
    headers: {
      "Content-Type": photo.contentType,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      ETag: etag,
    },
  });
});

app.notFound((c) => c.json({ code: "not_found", message: "API route not found." }, 404));

export default app;
