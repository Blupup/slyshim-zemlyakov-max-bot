CREATE TABLE IF NOT EXISTS complaint_list_preferences (
 user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 scope TEXT NOT NULL,
 filters JSONB NOT NULL DEFAULT '{}',
 page INTEGER NOT NULL DEFAULT 0 CHECK (page >= 0),
 PRIMARY KEY (user_id,scope)
);
