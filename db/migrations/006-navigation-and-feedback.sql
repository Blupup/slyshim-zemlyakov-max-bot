ALTER TABLE complaints ADD COLUMN IF NOT EXISTS rating_expired_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS conversation_drafts (
 user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL,
 draft_key TEXT NOT NULL,
 step TEXT NOT NULL,
 data JSONB NOT NULL,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,role,draft_key)
);
CREATE INDEX IF NOT EXISTS status_history_delivered
 ON status_history(complaint_id,created_at DESC,id DESC) WHERE new_status='answered';

