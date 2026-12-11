ALTER TABLE games ADD COLUMN last_command_fingerprint TEXT;

CREATE UNIQUE INDEX command_results_host_command_id
  ON command_results(command_id)
  WHERE actor_role = 'host';
