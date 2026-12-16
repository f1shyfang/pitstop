from pathlib import Path
import re
root=Path(__file__).resolve().parents[5]
base=(root/'apps/web/src/modules/publishing/infrastructure/staging/0029_pilot_publishing_posts.sql').read_text()
parts=[]
def add(s): parts.append(s.strip())
def function(name):
    m=re.search(r'CREATE FUNCTION '+name+r'\(.*?\$\$;',base,re.S)
    if not m: raise ValueError(name)
    return m.group(0)
add('''-- UNREGISTERED0032 RECONSTRUCTED WIP. Original /tmp draft was lost on runtime reset.
-- This is a NEW proposal requiring fresh native/independent verification; no historical byte-equality claim.
CREATE TABLE publishing_tiktok_creator_reviews (
 id uuid NOT NULL, workspace_id uuid NOT NULL, actor_user_id uuid NOT NULL,
 account_id uuid NOT NULL, account_revision bigint NOT NULL,
 credential_id uuid NOT NULL, credential_revision bigint NOT NULL, credential_fingerprint text NOT NULL,
 actor_session_hash text NOT NULL, session_key_id text NOT NULL, provider_subject text NOT NULL,
 creator jsonb NOT NULL, observed_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 audit_id uuid NOT NULL, result_hash text NOT NULL, creation_transaction_id bigint NOT NULL DEFAULT txid_current(),
 CONSTRAINT publishing_tiktok_creator_review_pk PRIMARY KEY(id),
 CONSTRAINT publishing_tiktok_creator_review_tenant_unique UNIQUE(workspace_id,id),
 CONSTRAINT publishing_tiktok_creator_review_bounds_ck CHECK ((account_revision BETWEEN 1 AND 9000000000000000 AND credential_revision BETWEEN 1 AND 9000000000000000 AND expires_at=observed_at+interval '5 minutes' AND credential_fingerprint ~ '^[a-f0-9]{64}$' AND actor_session_hash ~ '^[a-f0-9]{64}$' AND result_hash ~ '^[a-f0-9]{64}$' AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$' AND length(provider_subject) BETWEEN 1 AND 256 AND octet_length(creator::text)<=8192) IS TRUE),
 CONSTRAINT publishing_tiktok_creator_review_workspace_fk FOREIGN KEY(workspace_id) REFERENCES identity_workspaces(id) ON DELETE RESTRICT,
 CONSTRAINT publishing_tiktok_creator_review_actor_fk FOREIGN KEY(actor_user_id) REFERENCES users(id) ON DELETE RESTRICT,
 CONSTRAINT publishing_tiktok_creator_review_audit_fk FOREIGN KEY(audit_id) REFERENCES identity_audit_events(id) ON DELETE RESTRICT,
 CONSTRAINT publishing_tiktok_creator_review_account_fk FOREIGN KEY(workspace_id,account_id) REFERENCES publishing_accounts(workspace_id,id) ON DELETE RESTRICT,
 CONSTRAINT publishing_tiktok_creator_review_credential_fk FOREIGN KEY(workspace_id,credential_id) REFERENCES publishing_credential_vault(workspace_id,id) ON DELETE RESTRICT
)''')
add("CREATE INDEX publishing_tiktok_creator_review_account_idx ON publishing_tiktok_creator_reviews(workspace_id,account_id,observed_at)")
add('''ALTER TABLE publishing_pilot_post_operations
 ADD COLUMN provider text NOT NULL DEFAULT 'youtube',
 ADD COLUMN provider_operation_id text,
 ADD COLUMN creator_receipt_id uuid,
 ADD CONSTRAINT publishing_post_operation_creator_fk FOREIGN KEY(workspace_id,creator_receipt_id) REFERENCES publishing_tiktok_creator_reviews(workspace_id,id) ON DELETE RESTRICT''')
add("ALTER TABLE publishing_pilot_post_operations DROP CONSTRAINT publishing_post_operation_protocol_ck")
add("ALTER TABLE publishing_pilot_post_operations ADD CONSTRAINT publishing_post_operation_protocol_ck CHECK (((protocol='pilot_publishing_post_v1' AND provider='youtube' AND creator_receipt_id IS NULL AND provider_operation_id IS NULL) OR (protocol='pilot_publishing_post_v2' AND provider='tiktok' AND creator_receipt_id IS NOT NULL AND next_offset=0 AND (provider_operation_id IS NULL OR length(provider_operation_id) BETWEEN 1 AND 64))) IS TRUE)")
add("ALTER TABLE publishing_pilot_post_phases ADD COLUMN protocol text NOT NULL DEFAULT 'pilot_publishing_post_v1', ADD COLUMN fetch_token_hash text, ADD COLUMN fetch_expires_at timestamptz")
add("ALTER TABLE publishing_pilot_post_phases DROP CONSTRAINT publishing_post_phase_kind_ck")
add("ALTER TABLE publishing_pilot_post_phases ADD CONSTRAINT publishing_post_phase_kind_ck CHECK ((((protocol='pilot_publishing_post_v1' AND kind IN ('initialize','upload','probe','verify','recover') AND fetch_token_hash IS NULL AND fetch_expires_at IS NULL) OR (protocol='pilot_publishing_post_v2' AND kind IN ('creator_check','initialize','probe','verify','recover') AND start_offset=0 AND ((kind='initialize' AND fetch_token_hash ~ '^[a-f0-9]{64}$' AND fetch_expires_at>created_at AND fetch_expires_at<=created_at+interval '15 minutes') OR (kind<>'initialize' AND fetch_token_hash IS NULL AND fetch_expires_at IS NULL)))) AND request_digest ~ '^[a-f0-9]{64}$' AND ((kind='recover')=(recovery_evidence_id IS NOT NULL))) IS TRUE)")
add("CREATE UNIQUE INDEX publishing_post_phase_fetch_token_unique ON publishing_pilot_post_phases(fetch_token_hash) WHERE fetch_token_hash IS NOT NULL")
add("ALTER TABLE publishing_pilot_post_outcomes ADD COLUMN protocol text NOT NULL DEFAULT 'pilot_publishing_post_v1', ADD COLUMN provider_receipt jsonb")
add("ALTER TABLE publishing_pilot_post_outcomes DROP CONSTRAINT publishing_post_outcome_matrix_ck")
old=re.search(r'CONSTRAINT publishing_post_outcome_matrix_ck CHECK \((.+)\),\n',base).group(1)
# Preserve the exact V1 closed matrix under the V1 branch.
v2='''next_offset IS NULL AND (
 (kind='creator' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_creator_check_v1' AND jsonb_typeof(provider_receipt->'eligible')='boolean' AND jsonb_typeof(provider_receipt->'creator')='object')
 OR (kind='session' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NOT NULL AND octet_length(sealed_session) BETWEEN 29 AND 16384 AND session_key_id ~ '^[A-Za-z0-9._-]{1,64}$' AND evidence_hash IS NULL AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_direct_session_v1' AND length(provider_receipt->>'publishId') BETWEEN 1 AND 64 AND provider_receipt->>'sourceTokenDigest' ~ '^[a-f0-9]{64}$' AND provider_receipt->>'sourceExpiresAtMs' ~ '^[0-9]{1,16}$')
 OR (kind='processing' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_direct_status_v1' AND provider_receipt->>'status'='PROCESSING_DOWNLOAD')
 OR (kind='public' AND phase_id IS NOT NULL AND reason IS NULL AND remote_id ~ '^[0-9]{1,20}$' AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash ~ '^[a-f0-9]{64}$' AND actor_user_id IS NULL AND provider_receipt->>'protocol'='tiktok_direct_status_v1' AND provider_receipt->>'status'='PUBLISH_COMPLETE' AND jsonb_array_length(provider_receipt->'publicIds')=1)
 OR (kind='unknown' AND phase_id IS NOT NULL AND reason IN ('request_uncertain','evidence_unavailable','provider_failed','authority_unavailable','configuration_unavailable','public_cardinality_unavailable') AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND actor_user_id IS NULL AND ((reason='public_cardinality_unavailable' AND provider_receipt->>'protocol'='tiktok_direct_status_v1' AND provider_receipt->>'status'='PUBLISH_COMPLETE' AND jsonb_array_length(provider_receipt->'publicIds') BETWEEN 1 AND 100) OR (reason<>'public_cardinality_unavailable' AND provider_receipt IS NULL)))
 OR (kind='nonsubmitted' AND phase_id IS NOT NULL AND reason='deadline_before_dispatch' AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NULL)
 OR (kind='cancelled' AND phase_id IS NULL AND reason='cancelled_before_content' AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NOT NULL)
 OR (kind='unsent' AND phase_id IS NULL AND reason IN ('authority_revoked','grant_revoked','schedule_overdue') AND remote_id IS NULL AND sealed_session IS NULL AND session_key_id IS NULL AND evidence_hash IS NULL AND provider_receipt IS NULL AND actor_user_id IS NULL)
)'''
add(f"ALTER TABLE publishing_pilot_post_outcomes ADD CONSTRAINT publishing_post_outcome_matrix_ck CHECK (((protocol='pilot_publishing_post_v1' AND provider_receipt IS NULL AND ({old})) OR (protocol='pilot_publishing_post_v2' AND (provider_receipt IS NULL OR octet_length(provider_receipt::text)<=32768) AND ({v2}))) IS TRUE)")
# Remaining reconstructed assertions are in the companion checked-in SQL fragment.
parts+=(Path(__file__).with_name('assertions.sql.txt').read_text().split('--> statement-breakpoint'))
# Keep original V1 queries as exact source-derived branches, adapting only V2 clone.
admission=function('publishing_post_assert_admission').replace('publishing_post_assert_admission(','publishing_post_v2_assert_admission(',1)
admission=admission.replace("s.mode='youtube_shorts'", "s.mode='tiktok_direct'").replace("ac.provider='youtube'", "ac.provider='tiktok'").replace("v.provider='youtube'", "v.provider='tiktok'").replace("ac.mode_capabilities->>'youtube_shorts'", "ac.mode_capabilities->>'tiktok_direct'")
admission=re.sub(r"ac.granted_scopes && ARRAY\['https://www.googleapis.com/auth/youtube.upload'.*?\]::text\[\]\s*AND ac.granted_scopes && ARRAY\['https://www.googleapis.com/auth/youtube.readonly'.*?\]::text\[\]", "ac.granted_scopes @> ARRAY['video.publish']::text[]",admission,flags=re.S)
admission=admission.replace("JOIN identity_memberships m", "JOIN publishing_tiktok_creator_reviews cr ON cr.workspace_id=s.workspace_id AND cr.id::text=publishing_tiktok_snapshot_context(s.provider_options)->>'creatorReceiptId'\n JOIN identity_memberships m")
admission=admission.replace("AND s.mode='tiktok_direct'", "AND cr.actor_user_id=a AND cr.account_id=ac.id AND cr.account_revision=ac.revision AND cr.credential_id=v.id AND cr.credential_revision=v.revision AND cr.credential_fingerprint=encode(digest(v.sealed_payload,'sha256'),'hex') AND cr.expires_at>clock_timestamp() AND cr.result_hash=publishing_tiktok_creator_hash(cr) AND cr.result_hash=publishing_tiktok_snapshot_context(s.provider_options)->>'creatorReceiptDigest' AND publishing_tiktok_creator_eligible(cr.creator,publishing_tiktok_snapshot_context(s.provider_options)->'consent',(publishing_tiktok_snapshot_context(s.provider_options)->>'durationMs')::bigint)\n AND s.mode='tiktok_direct'")
add(admission)
bound=function('publishing_post_assert_bound').replace('publishing_post_assert_bound(', 'publishing_post_v2_assert_bound(',1).replace("'pilot_publishing_post_v1'", "'pilot_publishing_post_v2'").replace("'youtube_shorts'", "'tiktok_direct'")
bound=bound.replace("AND s.account_id=o.account_id", "AND o.provider='tiktok' AND o.creator_receipt_id::text=publishing_tiktok_snapshot_context(s.provider_options)->>'creatorReceiptId' AND EXISTS(SELECT 1 FROM publishing_tiktok_creator_reviews cr WHERE cr.workspace_id=w AND cr.id=o.creator_receipt_id AND cr.actor_user_id=o.initiator_user_id AND cr.account_id=o.account_id AND cr.account_revision=o.account_revision AND cr.credential_id=o.credential_id AND cr.result_hash=publishing_tiktok_snapshot_context(s.provider_options)->>'creatorReceiptDigest' AND cr.result_hash=publishing_tiktok_creator_hash(cr))\n AND s.account_id=o.account_id")
add(bound)
# Admission/bound SQL wrappers retain original query body exactly; bound query is durable, not current member authority.
for name,condition,call in [
 ('publishing_post_assert_admission',"EXISTS(SELECT 1 FROM publishing_placement_snapshots WHERE workspace_id=w AND placement_id=pid AND revision=rev AND mode='tiktok_direct')",'publishing_post_v2_assert_admission(w,a,jid,pid,rev,d,aid)'),
 ('publishing_post_assert_bound',"EXISTS(SELECT 1 FROM publishing_pilot_post_operations WHERE workspace_id=w AND id=op AND protocol='pilot_publishing_post_v2')",'publishing_post_v2_assert_bound(w,op)')]:
 f=function(name).replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION',1)
 f=f.replace(' SELECT EXISTS (',f' SELECT CASE WHEN {condition} THEN {call} ELSE EXISTS (',1)
 f=f.replace('\n$$;',' END\n$$;')
 if name.endswith('admission'): f=f.replace(' SELECT CASE', ' SELECT CASE WHEN publishing_post_has_cardinality_anomaly(w) THEN false ELSE CASE',1).replace(' END\n$$;', ' END END\n$$;')
 add(f)
# Preserve exact V1 hash while extending only V2.
f=function('publishing_post_outcome_hash').replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION',1)
legacy=f[f.index(' SELECT ')+8:f.rindex('\n$$;')]
add(f[:f.index(' SELECT ')]+" SELECT CASE WHEN r.protocol='pilot_publishing_post_v2' THEN encode(digest(convert_to((to_jsonb(r)-ARRAY['result_hash','created_at'])::text,'UTF8'),'sha256'),'hex') ELSE "+legacy+" END\n$$;")
for name,branch in [
 ('publishing_post_operation_guard'," IF TG_OP<>'DELETE' AND NEW.protocol='pilot_publishing_post_v2' THEN RETURN publishing_post_v2_check_operation(NEW,OLD,TG_OP); END IF;\n"),
 ('publishing_post_phase_guard'," IF TG_OP='INSERT' AND NEW.protocol='pilot_publishing_post_v2' THEN RETURN publishing_post_v2_check_phase(NEW); END IF;\n"),
 ('publishing_post_outcome_guard'," IF TG_OP='INSERT' AND NEW.protocol='pilot_publishing_post_v2' THEN RETURN publishing_post_v2_check_outcome(NEW); END IF;\n"),
 ('publishing_post_assert_terminal'," IF EXISTS(SELECT 1 FROM publishing_pilot_post_operations WHERE workspace_id=w AND id=op AND protocol='pilot_publishing_post_v2') THEN RETURN publishing_post_v2_assert_terminal(w,op,result); END IF;\n"),
 ('publishing_post_late_evidence_guard'," IF TG_OP IN ('UPDATE','DELETE') AND OLD.redacted_evidence->>'protocol'='pilot_publication_late_v2' THEN RAISE EXCEPTION 'Immutable original TikTok late evidence' USING ERRCODE='23514'; END IF;\n IF TG_OP='INSERT' AND NEW.redacted_evidence->>'protocol'='pilot_publication_late_v2' THEN RETURN publishing_post_v2_check_late(NEW); END IF;\n")]:
 f=function(name).replace('CREATE FUNCTION','CREATE OR REPLACE FUNCTION',1).replace('BEGIN\n','BEGIN\n'+branch,1)
 if name in ('publishing_post_phase_guard','publishing_post_outcome_guard'):
  f=f.replace(" SELECT * INTO STRICT j FROM publishing_jobs WHERE workspace_id=NEW.workspace_id AND id=o.job_id;", " IF o.protocol<>'pilot_publishing_post_v1' THEN RAISE EXCEPTION 'Cross-protocol publication writer' USING ERRCODE='23514'; END IF;\n SELECT * INTO STRICT j FROM publishing_jobs WHERE workspace_id=NEW.workspace_id AND id=o.job_id;")
 if name=='publishing_post_phase_guard':
  needle=" SELECT * INTO STRICT j FROM publishing_jobs WHERE workspace_id=NEW.workspace_id AND id=o.job_id;"
  f=f.replace(needle," IF NEW.kind IN ('initialize','upload') AND publishing_post_has_cardinality_anomaly(o.workspace_id) THEN RAISE EXCEPTION 'Known public cardinality anomaly blocks new content' USING ERRCODE='23514'; END IF;\n"+needle)
 add(f)
output=root/'apps/web/src/modules/publishing/infrastructure/staging/0032_provider_aware_publication_v2.sql'
output.write_text('\n--> statement-breakpoint\n'.join(p.strip().rstrip(';')+';' for p in parts if p.strip())+'\n')
