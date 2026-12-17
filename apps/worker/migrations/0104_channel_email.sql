CREATE INDEX IF NOT EXISTS index_rooms_on_email_name
  ON rooms (lower(replace(trim(name), ' ', '-'))) WHERE kind <> 'direct';
