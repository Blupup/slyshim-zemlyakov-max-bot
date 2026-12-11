-- Earlier approval used "redirected" for an empty routing result.
WITH changed AS (
 UPDATE complaints c SET status='awaiting_assignment',updated_at=now()
 WHERE c.status='redirected' AND c.executor_id IS NULL AND c.moderator_id IS NOT NULL
   AND NOT EXISTS (
    SELECT 1 FROM audit_log a
    WHERE a.entity='complaints' AND a.entity_id=c.id AND a.action='executor_assigned'
   )
   AND NOT EXISTS (
    SELECT 1 FROM status_history h WHERE h.complaint_id=c.id AND h.new_status='in_work'
   )
 RETURNING id
)
INSERT INTO status_history(complaint_id,old_status,new_status)
SELECT id,'redirected','awaiting_assignment' FROM changed;

CREATE INDEX IF NOT EXISTS attachments_object_key ON attachments(object_key);
