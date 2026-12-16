ALTER TABLE boosts ADD COLUMN ai_root TEXT;
ALTER TABLE boosts ADD COLUMN ai_retry_at INTEGER;
UPDATE boosts SET ai_root = coalesce((SELECT parent_id FROM messages WHERE id = boosts.message_id), message_id)
  WHERE ai_status IN ('delivering', 'working');
CREATE INDEX ai_pending_thread ON boosts (room_id, booster_id, ai_root, message_id)
  WHERE ai_status IN ('delivering', 'working');
CREATE INDEX ai_retry_due ON boosts (room_id, ai_retry_at) WHERE ai_retry_at IS NOT NULL;
