ALTER TABLE complaints
 ADD COLUMN IF NOT EXISTS rated_at TIMESTAMPTZ,
 ADD COLUMN IF NOT EXISTS rating_declined_at TIMESTAMPTZ;
ALTER TABLE clarifications
 ADD COLUMN IF NOT EXISTS request_id BIGINT REFERENCES clarifications(id) ON DELETE SET NULL;
ALTER TABLE notifications
 ADD COLUMN IF NOT EXISTS response_id BIGINT REFERENCES responses(id) ON DELETE SET NULL,
 ADD COLUMN IF NOT EXISTS clarification_id BIGINT REFERENCES clarifications(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS notification_rating_reminder_once
 ON notifications(complaint_id, recipient_id) WHERE kind='rating_reminder';

UPDATE complaints c SET rated_at = (
 SELECT min(a.created_at) FROM audit_log a
 WHERE a.entity='complaints' AND a.entity_id=c.id AND a.action='answer_rated'
 AND a.details->>'rating'=c.rating
) WHERE c.rating IS NOT NULL AND c.rated_at IS NULL;
