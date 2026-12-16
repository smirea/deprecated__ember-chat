-- Keep one timed activity alongside the message's reactions so it shares their lifecycle.
-- Ordinary reactions have a NULL ai_status and are never interpreted as progress.
ALTER TABLE boosts ADD COLUMN ai_status TEXT;
ALTER TABLE boosts ADD COLUMN ai_started_at TEXT;
ALTER TABLE boosts ADD COLUMN ai_finished_at TEXT;
CREATE UNIQUE INDEX ai_activity_by_message ON boosts (message_id, booster_id) WHERE ai_status IS NOT NULL;
CREATE INDEX pending_ai_replies ON boosts (room_id, booster_id) WHERE ai_status = 'working';
