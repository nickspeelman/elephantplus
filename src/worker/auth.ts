import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { randomId, randomToken, sha256 } from "./crypto";
import type { AuthRole, AuthSession, Env, Variables } from "./types";
import { HttpError, removedSeatError } from "./types";

type AppContext = Context<{ Bindings: Env; Variables: Variables }>;

interface SessionRow {
  id: string;
  token_digest: string;
  role: AuthRole;
  game_id: string | null;
  game_code: string | null;
  player_id: string | null;
  player_status: string | null;
  session_generation: number | null;
  csrf_token: string;
  csrf_digest: string;
  expires_at: string;
}

export interface SessionMaterial {
  id: string;
  token: string;
  tokenDigest: string;
  csrf: string;
  csrfDigest: string;
  role: AuthRole;
  gameId: string | null;
  playerId: string | null;
  generation: number | null;
  createdAt: string;
  expiresAt: string;
}

function secureCookies(env: Env): boolean {
  return env.COOKIE_SECURE !== "false";
}

function cookieName(env: Env, role: AuthRole): string {
  const prefix = secureCookies(env) ? "__Secure-" : "";
  return `${prefix}elephant_${role}`;
}

export async function makeSession(
  role: AuthRole,
  now: string,
  gameId: string | null = null,
  playerId: string | null = null,
  generation: number | null = null,
  fixedSecrets?: { token: string; csrf: string },
): Promise<SessionMaterial> {
  const token = fixedSecrets?.token ?? randomToken(32);
  const csrf = fixedSecrets?.csrf ?? randomToken(24);
  const lifetime = role === "host" ? 24 * 60 * 60 * 1000 : 14 * 24 * 60 * 60 * 1000;
  return {
    id: randomId("session"),
    token,
    tokenDigest: await sha256(token),
    csrf,
    csrfDigest: await sha256(csrf),
    role,
    gameId,
    playerId,
    generation,
    createdAt: now,
    expiresAt: new Date(Date.parse(now) + lifetime).toISOString(),
  };
}

export function sessionInsert(db: D1Database, session: SessionMaterial): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO auth_sessions
       (id, token_digest, role, game_id, player_id, session_generation, csrf_token, csrf_digest,
        created_at, expires_at, last_seen_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    )
    .bind(
      session.id,
      session.tokenDigest,
      session.role,
      session.gameId,
      session.playerId,
      session.generation,
      session.csrf,
      session.csrfDigest,
      session.createdAt,
      session.expiresAt,
      session.createdAt,
    );
}

export async function persistSession(env: Env, session: SessionMaterial): Promise<void> {
  await sessionInsert(env.DB, session).run();
}

export function setSessionCookie(c: AppContext, session: SessionMaterial): void {
  const maxAge = Math.max(0, Math.floor((Date.parse(session.expiresAt) - Date.now()) / 1000));
  setCookie(c, cookieName(c.env, session.role), session.token, {
    httpOnly: true,
    secure: secureCookies(c.env),
    sameSite: secureCookies(c.env) ? "None" : "Lax",
    path: "/api",
    maxAge,
  });
}

export function clearSessionCookie(c: AppContext, role: AuthRole): void {
  deleteCookie(c, cookieName(c.env, role), {
    secure: secureCookies(c.env),
    path: "/api",
  });
}

export async function readSession(c: AppContext, role: AuthRole, game?: { id: string } | { code: string }): Promise<AuthSession | null> {
  const token = getCookie(c, cookieName(c.env, role));
  if (!token) return null;
  const digest = await sha256(token);
  const row = await c.env.DB.prepare(
    `SELECT s.id, s.token_digest, s.role, s.game_id, g.code AS game_code, s.player_id, p.status AS player_status, s.session_generation,
            s.csrf_token, s.csrf_digest, s.expires_at
       FROM auth_sessions s
       LEFT JOIN games g ON s.game_id = g.id
       LEFT JOIN players p
         ON s.game_id = p.game_id AND s.player_id = p.id
      WHERE s.token_digest = ? AND s.role = ?
        AND s.expires_at > ?
        AND ((s.revoked_at IS NULL AND (s.role = 'host' OR p.session_generation = s.session_generation))
             OR (s.role = 'player' AND p.status = 'removed'))`,
  )
    .bind(digest, role, new Date().toISOString())
    .first<SessionRow>();
  if (!row) return null;
  if (row.player_status === "removed") {
    const sameGame = game && ("id" in game ? row.game_id === game.id : row.game_code === game.code.trim().toUpperCase());
    if (sameGame) throw removedSeatError();
    return null;
  }
  return {
    id: row.id,
    tokenDigest: row.token_digest,
    role: row.role,
    gameId: row.game_id,
    playerId: row.player_id,
    generation: row.session_generation,
    csrfToken: row.csrf_token,
    csrfDigest: row.csrf_digest,
    expiresAt: row.expires_at,
  };
}

export function requireRole(role: AuthRole) {
  return createMiddleware<{ Bindings: Env; Variables: Variables }>(async (c, next) => {
    const gameCode = role === "player" ? c.req.param("code") : undefined;
    const session = await readSession(c, role, gameCode ? { code: gameCode } : undefined);
    if (!session) throw new HttpError(401, "Sign in is required.", "not_authenticated");
    c.set("auth", session);
    await next();
  });
}

export function requireCsrf() {
  return createMiddleware<{ Bindings: Env; Variables: Variables }>(async (c, next) => {
    const session = c.get("auth");
    const token = c.req.header("X-CSRF-Token");
    if (!token || (await sha256(token)) !== session.csrfDigest) {
      throw new HttpError(403, "The request could not be verified. Refresh and try again.", "csrf_failed");
    }
    await next();
  });
}

export async function rotateCsrf(c: AppContext): Promise<string> {
  const session = c.get("auth");
  const token = randomToken(24);
  const digest = await sha256(token);
  await c.env.DB.prepare("UPDATE auth_sessions SET csrf_token = ?, csrf_digest = ? WHERE token_digest = ?")
    .bind(token, digest, session.tokenDigest)
    .run();
  session.csrfDigest = digest;
  session.csrfToken = token;
  return token;
}

export async function revokeCurrentSession(c: AppContext): Promise<void> {
  const session = c.get("auth");
  await c.env.DB.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE token_digest = ?")
    .bind(new Date().toISOString(), session.tokenDigest)
    .run();
  clearSessionCookie(c, session.role);
}
