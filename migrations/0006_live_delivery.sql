ALTER TABLE games ADD COLUMN public_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE games ADD COLUMN pool_favorites_json TEXT NOT NULL DEFAULT '[]';

-- The public cache contains only leader IDs. Votes and totals stay private.
UPDATE games SET pool_favorites_json = (
  SELECT json_group_array(target) FROM (
    SELECT picks.target_player_id AS target
      FROM pool_picks picks JOIN players p ON p.game_id = picks.game_id AND p.id = picks.target_player_id
     WHERE picks.game_id = games.id AND p.status = 'trading'
     GROUP BY picks.target_player_id
    HAVING COUNT(*) = (
      SELECT MAX(votes) FROM (
        SELECT COUNT(*) AS votes
          FROM pool_picks ballot JOIN players candidate ON candidate.game_id = ballot.game_id AND candidate.id = ballot.target_player_id
         WHERE ballot.game_id = games.id AND candidate.status = 'trading'
         GROUP BY ballot.target_player_id
      )
    ) ORDER BY target
  )
) WHERE pool_open = 1;

CREATE TRIGGER live_photo_added AFTER INSERT ON photos BEGIN
  UPDATE games SET public_revision = public_revision + 1 WHERE id = NEW.game_id;
END;

CREATE TRIGGER live_photo_changed AFTER UPDATE OF revision ON photos
WHEN NEW.revision <> OLD.revision BEGIN
  UPDATE games SET public_revision = public_revision + 1 WHERE id = NEW.game_id;
END;
