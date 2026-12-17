ALTER TABLE "planning_message_media" ADD COLUMN "media_version" integer;--> statement-breakpoint
ALTER TABLE "planning_message_media" ADD CONSTRAINT "planning_message_media_version_check" CHECK (media_version IS NULL OR media_version > 0);

--> statement-breakpoint
-- Existing UUID-only links deliberately keep a null version. Do not infer a
-- revision from today's media row or keep the underlying bytes from expiring.
CREATE FUNCTION public.planning_guard_message_media()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'planning_message_media_immutable' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.media_version IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.planning_messages m
    JOIN public.planning_requests r
      ON r.workspace_id=m.workspace_id AND r.id=m.request_id
    WHERE m.workspace_id=NEW.workspace_id AND m.id=NEW.message_id
      AND m.role='user' AND r.kind='chat' AND r.thread_id=m.thread_id
      AND r.actor_id=m.created_by AND r.state='unavailable'
      AND r.error_code='MEDIA_CONTEXT_UNAVAILABLE'
      AND r.input->>'messageId'=m.id::text
      AND jsonb_typeof(r.input->'mediaRefs')='array'
      AND r.input->'mediaRefs'->(NEW.position) =
        jsonb_build_object('id',NEW.media_id,'version',NEW.media_version)
  ) THEN
    RAISE EXCEPTION 'planning_message_media_invalid_reference' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER planning_message_media_guard
BEFORE INSERT OR UPDATE ON public.planning_message_media
FOR EACH ROW EXECUTE FUNCTION public.planning_guard_message_media();
