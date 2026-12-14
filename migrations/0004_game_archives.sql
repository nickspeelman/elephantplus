ALTER TABLE games ADD COLUMN archived_at TEXT;
ALTER TABLE games ADD COLUMN replacement_game_id TEXT;

CREATE INDEX games_archived_at ON games(archived_at, updated_at);
