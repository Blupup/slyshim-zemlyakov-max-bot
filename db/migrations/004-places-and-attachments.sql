ALTER TABLE complaints
 ADD COLUMN IF NOT EXISTS place_type TEXT CHECK (place_type IN ('street','park','road','building','other')),
 ADD COLUMN IF NOT EXISTS place_object TEXT,
 ADD COLUMN IF NOT EXISTS place_hint TEXT,
 ADD COLUMN IF NOT EXISTS place_scope TEXT CHECK (place_scope IN ('specific','whole','uncertain'));

ALTER TABLE attachments
 ADD COLUMN IF NOT EXISTS clarification_id BIGINT REFERENCES clarifications(id) ON DELETE SET NULL,
 ADD COLUMN IF NOT EXISTS source TEXT CHECK (source IN ('citizen','clarification','executor')),
 ADD COLUMN IF NOT EXISTS original_name TEXT;
