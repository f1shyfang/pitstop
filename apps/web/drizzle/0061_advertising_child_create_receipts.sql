CREATE TABLE "advertising_child_create_receipts" (
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"operation" varchar(16) NOT NULL,
	"request_key" varchar(128) NOT NULL,
	"command_hash" varchar(64) NOT NULL,
	"campaign_id" uuid NOT NULL,
	"ad_set_id" uuid NOT NULL,
	"ad_id" uuid,
	"expected_revision" bigint NOT NULL,
	"campaign_revision_after_create" bigint NOT NULL,
	"audit_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "advertising_child_create_receipts_pkey" PRIMARY KEY("workspace_id","actor_id","operation","request_key"),
	CONSTRAINT "advertising_child_create_audit_uq" UNIQUE("audit_id"),
	CONSTRAINT "advertising_child_create_revision_uq" UNIQUE("workspace_id","campaign_id","expected_revision"),
	CONSTRAINT "advertising_child_create_ad_uq" UNIQUE("workspace_id","campaign_id","ad_set_id","ad_id"),
	CONSTRAINT "advertising_child_create_key_ck" CHECK (((request_key COLLATE "C") ~ '^[!-~]{16,128}$') IS TRUE),
	CONSTRAINT "advertising_child_create_hash_ck" CHECK (((command_hash COLLATE "C") ~ '^[0-9a-f]{64}$') IS TRUE),
	CONSTRAINT "advertising_child_create_operation_ck" CHECK (((operation = 'adset.create' AND ad_id IS NULL) OR (operation = 'ad.create' AND ad_id IS NOT NULL)) IS TRUE),
	CONSTRAINT "advertising_child_create_revision_ck" CHECK ((expected_revision BETWEEN 1 AND 8999999999999999 AND campaign_revision_after_create = expected_revision + 1) IS TRUE)
);
--> statement-breakpoint
ALTER TABLE "advertising_child_create_receipts" ADD CONSTRAINT "advertising_child_create_actor_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advertising_child_create_receipts" ADD CONSTRAINT "advertising_child_create_audit_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."identity_audit_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advertising_child_create_receipts" ADD CONSTRAINT "advertising_child_create_campaign_fk" FOREIGN KEY ("workspace_id","campaign_id") REFERENCES "public"."advertising_campaigns"("workspace_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "advertising_child_create_receipts" ADD CONSTRAINT "advertising_child_create_set_fk" FOREIGN KEY ("workspace_id","campaign_id","ad_set_id") REFERENCES "public"."advertising_ad_sets"("workspace_id","campaign_id","id") ON DELETE restrict ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "advertising_child_create_receipts" ADD CONSTRAINT "advertising_child_create_ad_fk" FOREIGN KEY ("workspace_id","campaign_id","ad_set_id","ad_id") REFERENCES "public"."advertising_ads"("workspace_id","campaign_id","ad_set_id","id") ON DELETE restrict ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
CREATE UNIQUE INDEX "advertising_child_create_set_uq" ON "advertising_child_create_receipts" USING btree (workspace_id,campaign_id,ad_set_id) WHERE ad_id IS NULL;
--> statement-breakpoint
-- A key can be acknowledged only by the creation transaction. The hash binds
-- the original parsed input in the application. It cannot be reconstructed
-- from a mutable ad, and the receipt must not retain ad copy or targeting.
CREATE FUNCTION public.advertising_check_child_create()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_set boolean := NEW.operation='adset.create';
  child_id uuid := CASE WHEN is_set THEN NEW.ad_set_id ELSE NEW.ad_id END;
BEGIN
  PERFORM 1 FROM public.identity_workspaces w
    JOIN public.identity_memberships m ON m.workspace_id=w.id AND m.user_id=w.owner_user_id
    WHERE w.id=NEW.workspace_id AND w.owner_user_id=NEW.actor_id
    FOR UPDATE OF w;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'advertising_child_owner_required' USING ERRCODE='23514';
  END IF;

  PERFORM 1 FROM public.advertising_campaigns c
    WHERE c.workspace_id=NEW.workspace_id AND c.id=NEW.campaign_id
      AND c.lifecycle='draft' AND c.cancellation_state='none' AND c.archived_at IS NULL
      AND c.revision=NEW.expected_revision
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'advertising_child_current_draft_required' USING ERRCODE='23514';
  END IF;

  IF is_set THEN
    IF EXISTS (SELECT 1 FROM public.advertising_ad_sets WHERE id=child_id) THEN
      RAISE EXCEPTION 'advertising_child_set_already_exists' USING ERRCODE='23514';
    END IF;
  ELSE
    PERFORM 1 FROM public.advertising_ad_sets s
      WHERE s.workspace_id=NEW.workspace_id AND s.campaign_id=NEW.campaign_id
        AND s.id=NEW.ad_set_id AND s.archived_at IS NULL FOR UPDATE;
    IF NOT FOUND OR EXISTS (SELECT 1 FROM public.advertising_ads WHERE id=child_id) THEN
      RAISE EXCEPTION 'advertising_child_new_ad_required' USING ERRCODE='23514';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.identity_audit_events a
    WHERE a.id=NEW.audit_id AND a.workspace_id=NEW.workspace_id
      AND a.actor_kind='user' AND a.actor_user_id=NEW.actor_id
      AND a.action=CASE WHEN is_set THEN 'advertising.adset.created' ELSE 'advertising.ad.created' END
      AND a.target_type=CASE WHEN is_set THEN 'ad_set' ELSE 'ad' END
      AND a.target_id=child_id::text AND a.metadata='{}'::jsonb
      AND a.xmin::text::bigint=txid_current()%4294967296
  ) THEN
    RAISE EXCEPTION 'advertising_child_original_audit_required' USING ERRCODE='23514';
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER advertising_child_create_before
BEFORE INSERT ON public.advertising_child_create_receipts
FOR EACH ROW EXECUTE FUNCTION public.advertising_check_child_create();
--> statement-breakpoint
-- Both references are deferred so the receipt precedes the actual child.
-- Validate the matching revision advance and exact hierarchy before commit.
CREATE FUNCTION public.advertising_check_created_child()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  inserting_xid bigint := txid_current()%4294967296;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.advertising_campaigns c
    JOIN public.advertising_ad_sets s ON s.workspace_id=c.workspace_id AND s.campaign_id=c.id
    WHERE c.workspace_id=NEW.workspace_id AND c.id=NEW.campaign_id
      AND c.revision=NEW.campaign_revision_after_create AND c.xmin::text::bigint=inserting_xid
      AND c.lifecycle='draft' AND c.cancellation_state='none' AND c.archived_at IS NULL
      AND s.id=NEW.ad_set_id AND s.archived_at IS NULL
      AND (
        (NEW.operation='adset.create' AND s.xmin::text::bigint=inserting_xid)
        OR (NEW.operation='ad.create' AND EXISTS (
          SELECT 1 FROM public.advertising_ads a
          WHERE a.workspace_id=s.workspace_id AND a.campaign_id=s.campaign_id
            AND a.ad_set_id=s.id AND a.id=NEW.ad_id AND a.archived_at IS NULL
            AND a.provider_image_hash IS NULL AND a.xmin::text::bigint=inserting_xid
        ))
      )
  ) THEN
    RAISE EXCEPTION 'advertising_child_creation_incomplete' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER advertising_child_create_commit
AFTER INSERT ON public.advertising_child_create_receipts
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION public.advertising_check_created_child();
--> statement-breakpoint
CREATE FUNCTION public.advertising_preserve_child_create()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'advertising_child_creation_immutable' USING ERRCODE='55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER advertising_child_create_immutable
BEFORE UPDATE OR DELETE ON public.advertising_child_create_receipts
FOR EACH ROW EXECUTE FUNCTION public.advertising_preserve_child_create();
--> statement-breakpoint
CREATE TRIGGER advertising_child_create_no_truncate
BEFORE TRUNCATE ON public.advertising_child_create_receipts
FOR EACH STATEMENT EXECUTE FUNCTION public.advertising_preserve_child_create();
--> statement-breakpoint
-- A matching creation audit must be an insert. Rewriting a historical event
-- would otherwise also give it the current transaction's xmin.
CREATE TRIGGER advertising_child_create_audit_immutable
BEFORE UPDATE ON public.identity_audit_events
FOR EACH ROW WHEN (
  OLD.action IN ('advertising.adset.created','advertising.ad.created')
  OR NEW.action IN ('advertising.adset.created','advertising.ad.created')
) EXECUTE FUNCTION public.advertising_preserve_child_create();
