export interface Env {
  DB: D1Database;
  LIVE_ROOMS: DurableObjectNamespace;
  HOST_PASSWORD_VERIFIER: string;
  ALLOWED_ORIGIN: string;
  PUBLIC_APP_URL: string;
  COOKIE_SECURE?: string;
  RULES_VERSION?: string;
  LOGIN_PEPPER?: string;
}

export type AuthRole = "host" | "player";

export interface AuthSession {
  id: string;
  tokenDigest: string;
  role: AuthRole;
  gameId: string | null;
  playerId: string | null;
  generation: number | null;
  csrfToken: string;
  csrfDigest: string;
  expiresAt: string;
}

export interface Variables {
  auth: AuthSession;
}

export interface GameRow {
  id: string;
  code: string;
  rules_version: string;
  config_json: string;
  state_json: string;
  phase: string;
  roster_frozen: number;
  version: number;
  pool_revision: number;
  public_revision: number;
  pool_favorites_json: string;
  ledger_sequence: number;
  pool_open: number;
  reveal_public: number;
  archived_at: string | null;
  replacement_game_id: string | null;
  last_command_id: string | null;
  last_command_fingerprint: string | null;
  host_undo_json?: string | null;
  rng_seed: string;
  created_at: string;
  updated_at: string;
}

export interface PlayerRow {
  id: string;
  game_id: string;
  seat_number: number;
  display_name: string;
  canonical_name: string;
  pronouns: string;
  pseudonym: string;
  status: string;
  gift_id: string | null;
  tokens: number;
  pool_slot_count: number;
  session_generation: number;
  photo_revision: number;
  joined_at: string;
  updated_at: string;
}

export interface EventDraft {
  type: string;
  timestamp?: string;
  phase?: string;
  cycle?: number | null;
  scheduledPlayerId?: string | null;
  chainId?: string | null;
  decisionId?: string | null;
  decidingPlayerId?: string | null;
  affectedPlayerId?: string | null;
  affectedGiftId?: string | null;
  causationEventId?: string | null;
  data?: unknown;
}

export interface PhotoRevision {
  kind: "player" | "gift";
  subjectId: string;
  revision: number;
  present: boolean;
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code = "request_error",
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export function removedSeatError(): HttpError {
  return new HttpError(410, "The host removed your seat from this game.", "player_removed");
}
