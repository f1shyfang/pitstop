// Static predicate for queries over planning_requests AS r. Legacy UUID-only
// rows have no input marker. Keep both forms out of new text-only execution.
export const requestHasMedia = `(
  r.kind='chat' AND (
    r.error_code IS NOT DISTINCT FROM 'MEDIA_CONTEXT_UNAVAILABLE'
    OR r.input ? 'mediaRefs'
    OR EXISTS (
      SELECT 1 FROM planning_messages m
      JOIN planning_message_media link
        ON link.workspace_id=m.workspace_id AND link.message_id=m.id
      WHERE m.workspace_id=r.workspace_id AND m.request_id=r.id
    )
  )
)`;
