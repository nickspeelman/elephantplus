import { hmacDigest } from "./crypto";
import type { Env } from "./types";
import { HttpError } from "./types";

interface AttemptRow {
  window_started_at: string;
  failures: number;
  blocked_until: string | null;
}

const WINDOW_MS = 15 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;

export async function loginKey(env: Env, address: string): Promise<string> {
  return hmacDigest(env.LOGIN_PEPPER ?? env.HOST_PASSWORD_VERIFIER, `host-login:${address}`);
}

export async function assertLoginAllowed(env: Env, key: string, now: string): Promise<void> {
  const row = await env.DB.prepare("SELECT * FROM login_attempts WHERE key = ?")
    .bind(key)
    .first<AttemptRow>();
  if (row?.blocked_until && Date.parse(row.blocked_until) > Date.parse(now)) {
    throw new HttpError(429, "Too many failed sign-in attempts. Try again later.", "login_throttled", {
      retryAfterSeconds: Math.ceil((Date.parse(row.blocked_until) - Date.parse(now)) / 1000),
    });
  }
}

export async function recordLoginFailure(env: Env, key: string, now: string): Promise<void> {
  const row = await env.DB.prepare("SELECT * FROM login_attempts WHERE key = ?")
    .bind(key)
    .first<AttemptRow>();
  const nowMs = Date.parse(now);
  const windowExpired = !row || nowMs - Date.parse(row.window_started_at) >= WINDOW_MS;
  const failures = windowExpired ? 1 : row.failures + 1;
  const started = windowExpired ? now : row.window_started_at;
  const blockedUntil = failures >= MAX_FAILURES ? new Date(nowMs + BLOCK_MS).toISOString() : null;
  await env.DB.prepare(
    `INSERT INTO login_attempts (key, window_started_at, failures, blocked_until)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       window_started_at = excluded.window_started_at,
       failures = excluded.failures,
       blocked_until = excluded.blocked_until`,
  )
    .bind(key, started, failures, blockedUntil)
    .run();
}

export async function clearLoginFailures(env: Env, key: string): Promise<void> {
  await env.DB.prepare("DELETE FROM login_attempts WHERE key = ?").bind(key).run();
}
