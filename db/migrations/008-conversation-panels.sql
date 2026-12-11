CREATE TABLE IF NOT EXISTS conversation_panels (
 user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 chat_key TEXT NOT NULL,
 message_id TEXT NOT NULL,
 active BOOLEAN NOT NULL DEFAULT TRUE,
 callbacks JSONB NOT NULL,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (user_id, chat_key, message_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS conversation_panels_active
 ON conversation_panels(user_id, chat_key) WHERE active;
