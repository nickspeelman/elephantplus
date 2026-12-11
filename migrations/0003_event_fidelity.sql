ALTER TABLE events ADD COLUMN principal_json TEXT;
ALTER TABLE events ADD COLUMN affected_player_ids_json TEXT;
ALTER TABLE events ADD COLUMN affected_gift_ids_json TEXT;
ALTER TABLE events ADD COLUMN private_player_id TEXT;
