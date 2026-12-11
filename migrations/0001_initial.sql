PRAGMA foreign_keys = ON;

CREATE TABLE games (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  rules_version TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  state_json TEXT NOT NULL,
  phase TEXT NOT NULL,
  roster_frozen INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,
  pool_revision INTEGER NOT NULL DEFAULT 0,
  ledger_sequence INTEGER NOT NULL DEFAULT 0,
  pool_open INTEGER NOT NULL DEFAULT 0,
  reveal_public INTEGER NOT NULL DEFAULT 0,
  last_command_id TEXT,
  rng_seed TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX games_phase ON games(phase, updated_at);

CREATE TABLE players (
  id TEXT NOT NULL,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  seat_number INTEGER NOT NULL,
  display_name TEXT NOT NULL,
  canonical_name TEXT NOT NULL,
  pronouns TEXT NOT NULL,
  pseudonym TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  gift_id TEXT,
  tokens INTEGER NOT NULL DEFAULT 0,
  pool_slot_count INTEGER NOT NULL DEFAULT 1,
  session_generation INTEGER NOT NULL DEFAULT 1,
  photo_revision INTEGER NOT NULL DEFAULT 0,
  joined_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(game_id, id),
  UNIQUE(game_id, seat_number),
  UNIQUE(game_id, canonical_name),
  UNIQUE(game_id, pseudonym)
);

CREATE INDEX players_game_status ON players(game_id, status, seat_number);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  timestamp TEXT NOT NULL,
  type TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'host',
  command_id TEXT NOT NULL,
  rules_version TEXT NOT NULL,
  phase TEXT NOT NULL,
  cycle INTEGER,
  scheduled_player_id TEXT,
  chain_id TEXT,
  decision_id TEXT,
  deciding_player_id TEXT,
  entered_by TEXT NOT NULL,
  affected_player_id TEXT,
  affected_gift_id TEXT,
  causation_event_id TEXT,
  data_json TEXT NOT NULL,
  UNIQUE(game_id, sequence)
);

CREATE INDEX events_game_sequence ON events(game_id, sequence);
CREATE INDEX events_game_type ON events(game_id, type, sequence);
CREATE INDEX events_command ON events(game_id, command_id);

CREATE TABLE command_results (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  command_id TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  actor_id TEXT,
  main_version INTEGER NOT NULL,
  pool_revision INTEGER NOT NULL,
  http_status INTEGER NOT NULL DEFAULT 200,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(game_id, command_id)
);

CREATE TABLE auth_sessions (
  id TEXT NOT NULL UNIQUE,
  token_digest TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('host', 'player')),
  game_id TEXT REFERENCES games(id) ON DELETE CASCADE,
  player_id TEXT,
  session_generation INTEGER,
  csrf_token TEXT NOT NULL,
  csrf_digest TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX auth_sessions_game_player ON auth_sessions(game_id, player_id);
CREATE INDEX auth_sessions_expiry ON auth_sessions(expires_at);

CREATE TABLE recovery_tokens (
  token_digest TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  consumed_by_session_id TEXT,
  revoked_at TEXT
);

CREATE INDEX recovery_tokens_game_player ON recovery_tokens(game_id, player_id, created_at);

CREATE TABLE pool_picks (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL,
  slot_index INTEGER NOT NULL,
  target_player_id TEXT,
  placed_at TEXT,
  priority_sequence INTEGER,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(game_id, player_id, slot_index)
);

CREATE UNIQUE INDEX pool_picks_unique_target
  ON pool_picks(game_id, player_id, target_player_id)
  WHERE target_player_id IS NOT NULL;
CREATE INDEX pool_picks_target ON pool_picks(game_id, target_player_id);
CREATE INDEX pool_picks_priority ON pool_picks(game_id, priority_sequence);

CREATE TABLE photos (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('player', 'gift')),
  subject_id TEXT NOT NULL,
  uploader_player_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  jpeg BLOB,
  width INTEGER,
  height INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(game_id, kind, subject_id)
);

CREATE INDEX photos_game_revision ON photos(game_id, revision);

CREATE TABLE feedback (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL,
  survey_version TEXT NOT NULL,
  answers_json TEXT NOT NULL,
  command_id TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  PRIMARY KEY(game_id, player_id),
  UNIQUE(game_id, command_id)
);

CREATE TABLE login_attempts (
  key TEXT PRIMARY KEY,
  window_started_at TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  blocked_until TEXT
);
