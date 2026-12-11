ALTER TABLE complaints
 ADD COLUMN IF NOT EXISTS settlement_id TEXT,
 ADD COLUMN IF NOT EXISTS settlement_label TEXT,
 ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;

ALTER TABLE complaints DROP CONSTRAINT IF EXISTS complaints_status_check;
ALTER TABLE complaints ADD CONSTRAINT complaints_status_check CHECK (
 status IN ('new','rejected','in_work','info_requested','answer_preparing','approved',
            'answered','closed','redirected','awaiting_assignment')
);

CREATE INDEX IF NOT EXISTS complaints_settlement_created ON complaints(settlement_id, created_at);
CREATE INDEX IF NOT EXISTS audit_complaint_actions ON audit_log(entity_id, id DESC) WHERE entity='complaints';

UPDATE complaints c SET assigned_at = (
 SELECT max(a.created_at) FROM audit_log a
 WHERE a.entity='complaints' AND a.entity_id=c.id AND a.action='executor_assigned'
   AND a.details->>'executor_id'=c.executor_id::text
) WHERE c.executor_id IS NOT NULL AND c.assigned_at IS NULL;
