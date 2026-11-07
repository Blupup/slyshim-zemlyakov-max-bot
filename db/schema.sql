-- «Слышим земляков»: самостоятельная схема (без таблиц прежнего университета).
CREATE TABLE IF NOT EXISTS users (
 id BIGSERIAL PRIMARY KEY,
 max_id TEXT UNIQUE NOT NULL,
 username TEXT,
 display_name TEXT,
 full_name TEXT,
 phone TEXT,
 email TEXT,
 address TEXT,
 role TEXT NOT NULL DEFAULT 'citizen' CHECK(role IN ('citizen','moderator','executor','admin')),
 is_active BOOLEAN NOT NULL DEFAULT TRUE,
 consent_at TIMESTAMPTZ,
 role_assigned_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users(lower(username)) WHERE username IS NOT NULL;
CREATE TABLE IF NOT EXISTS categories (
 id BIGSERIAL PRIMARY KEY,
 name TEXT NOT NULL,
 parent_id BIGINT REFERENCES categories(id) ON DELETE CASCADE,
 active BOOLEAN NOT NULL DEFAULT TRUE,
 sort_order INT NOT NULL DEFAULT 0,
 UNIQUE (parent_id,name)
);
CREATE INDEX IF NOT EXISTS categories_parent_idx ON categories(parent_id,sort_order);
CREATE TABLE IF NOT EXISTS settings (
 key TEXT PRIMARY KEY,
 value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS year_counters (
 year INT PRIMARY KEY,
 last_num INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS complaints (
 id BIGSERIAL PRIMARY KEY,
 reg_number TEXT NOT NULL UNIQUE,
 citizen_id BIGINT NOT NULL REFERENCES users(id),
 category_id BIGINT NOT NULL REFERENCES categories(id),
 subcategory_id BIGINT NOT NULL REFERENCES categories(id),
 description TEXT NOT NULL CHECK(char_length(description) BETWEEN 1 AND 2000),
 incident_address TEXT NOT NULL,
 incident_at TIMESTAMPTZ NOT NULL,
 status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','rejected','in_work','info_requested','answer_preparing','approved','answered','closed','redirected')),
 moderator_id BIGINT REFERENCES users(id),
 executor_id BIGINT REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 due_at TIMESTAMPTZ NOT NULL,
 closed_at TIMESTAMPTZ,
 rating TEXT CHECK(rating IN ('satisfied','unsatisfied')),
 rating_comment TEXT,
 executor_accepted_at TIMESTAMPTZ,
 first_reacted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS complaints_status_created ON complaints(status,created_at);
CREATE INDEX IF NOT EXISTS complaints_citizen ON complaints(citizen_id, created_at DESC);
CREATE INDEX IF NOT EXISTS complaints_executor ON complaints(executor_id,status);
CREATE TABLE IF NOT EXISTS attachments (
 id BIGSERIAL PRIMARY KEY,
 complaint_id BIGINT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
 response_id BIGINT,
 kind TEXT NOT NULL CHECK (kind IN ('image','video','file')),
 object_key TEXT NOT NULL,
 mime_type TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS responses (
 id BIGSERIAL PRIMARY KEY,
 complaint_id BIGINT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
 executor_id BIGINT NOT NULL REFERENCES users(id),
 body TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'review' CHECK(status IN ('review','approved','revision')),
 moderator_id BIGINT REFERENCES users(id),
 moderator_note TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 approved_at TIMESTAMPTZ
);
ALTER TABLE attachments DROP CONSTRAINT IF EXISTS attachments_response_id_fkey;
ALTER TABLE attachments ADD CONSTRAINT attachments_response_id_fkey FOREIGN KEY (response_id) REFERENCES responses(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS routing (
 subcategory_id BIGINT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
 executor_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 active BOOLEAN NOT NULL DEFAULT TRUE,
 PRIMARY KEY (subcategory_id, executor_id)
);
CREATE TABLE IF NOT EXISTS status_history (
 id BIGSERIAL PRIMARY KEY,
 complaint_id BIGINT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
 old_status TEXT,
 new_status TEXT NOT NULL,
 actor_id BIGINT REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS history_complaint ON status_history(complaint_id,created_at);
CREATE TABLE IF NOT EXISTS audit_log (
 id BIGSERIAL PRIMARY KEY,
 actor_id BIGINT REFERENCES users(id),
 actor_role TEXT,
 action TEXT NOT NULL,
 entity TEXT NOT NULL,
 entity_id BIGINT,
 details JSONB NOT NULL DEFAULT '{}',
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_created ON audit_log(created_at DESC);
CREATE TABLE IF NOT EXISTS notifications (
 id BIGSERIAL PRIMARY KEY,
 complaint_id BIGINT REFERENCES complaints(id) ON DELETE CASCADE,
 recipient_id BIGINT NOT NULL REFERENCES users(id),
 kind TEXT NOT NULL,
 message TEXT NOT NULL,
 delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK(delivery_status IN ('pending','sent','failed')),
 attempts INT NOT NULL DEFAULT 0,
 sent_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_pending ON notifications(delivery_status,created_at);
CREATE TABLE IF NOT EXISTS escalations (
 id BIGSERIAL PRIMARY KEY,
 complaint_id BIGINT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
 kind TEXT NOT NULL,
 recipient_id BIGINT NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(complaint_id,kind,recipient_id)
);
CREATE TABLE IF NOT EXISTS conversations (
 user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 step TEXT NOT NULL,
 data JSONB NOT NULL DEFAULT '{}',
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS clarifications (
 id BIGSERIAL PRIMARY KEY,
 complaint_id BIGINT NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
 author_id BIGINT NOT NULL REFERENCES users(id),
 text TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
