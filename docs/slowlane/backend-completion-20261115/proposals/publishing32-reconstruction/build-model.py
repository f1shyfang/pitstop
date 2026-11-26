from pathlib import Path
import re,json
root=Path(__file__).resolve().parents[5]
p=root/'apps/web/src/modules/publishing/infrastructure/schema.ts';s=p.read_text();ddl=(p.parent/'staging/0032_provider_aware_publication_v2.sql').read_text()
s='// UNREGISTERED reconstructed0032 WIP model proposal. Not compiled/adopted; fresh native catalog review required.\n'+s
for name in ['publishing_post_operation_protocol_ck','publishing_post_phase_kind_ck','publishing_post_outcome_matrix_ck']:
 m=re.search(r'ADD CONSTRAINT '+name+r' CHECK \((.*?)\);',ddl,re.S)
 if not m: raise ValueError(name)
 expr=m.group(1)
 s,n=re.subn(r'(parityCheck\(\s*"'+name+r'",\s*paritySql.raw\(\s*)"(?:[^"\\]|\\.)*"',lambda m:m.group(1)+json.dumps(expr),s)
 if n!=1: raise ValueError((name,n))
start=s.index('export const publishingPilotPostOperations');end=s.index('export const publishingPilotPostPhases',start)
seg=s[start:end].replace('    placementId:', '''    provider: text("provider").notNull().default(sql`'youtube'`),
    providerOperationId: text("provider_operation_id"),
    creatorReceiptId: uuid("creator_receipt_id"),
    placementId:''',1)
seg=seg.replace('    parityCheck(','''    parityForeignKey({name:"publishing_post_operation_creator_fk",columns:[t.workspaceId,t.creatorReceiptId],foreignColumns:[publishingTikTokCreatorReviews.workspaceId,publishingTikTokCreatorReviews.id]}).onDelete("restrict").onUpdate("no action"),
    parityCheck(''',1)
s=s[:start]+seg+s[end:]
start=s.index('export const publishingPilotPostPhases');end=s.index('export const publishingPilotPostOutcomes',start)
seg=s[start:end].replace('    operationId:', '''    protocol: text("protocol").notNull().default(sql`'pilot_publishing_post_v1'`),
    fetchTokenHash: text("fetch_token_hash"),
    fetchExpiresAt: timestamp("fetch_expires_at", {withTimezone:true}),
    operationId:''',1)
seg=seg.replace('    parityCheck(','''    parityUniqueIndex("publishing_post_phase_fetch_token_unique").on(t.fetchTokenHash).where(sql`${t.fetchTokenHash} IS NOT NULL`),
    parityCheck(''',1)
s=s[:start]+seg+s[end:]
start=s.index('export const publishingPilotPostOutcomes');seg=s[start:].replace('    operationId:', '''    protocol: text("protocol").notNull().default(sql`'pilot_publishing_post_v1'`),
    providerReceipt: jsonb("provider_receipt"),
    operationId:''',1);s=s[:start]+seg
check=re.search(r'CONSTRAINT publishing_tiktok_creator_review_bounds_ck CHECK \((.*?)\),\n',ddl,re.S).group(1)
s+='''\nexport const publishingTikTokCreatorReviews = pgTable("publishing_tiktok_creator_reviews", {
 id:uuid("id").notNull(),workspaceId:uuid("workspace_id").notNull(),actorUserId:uuid("actor_user_id").notNull(),
 accountId:uuid("account_id").notNull(),accountRevision:bigint("account_revision",{mode:"bigint"}).notNull(),
 credentialId:uuid("credential_id").notNull(),credentialRevision:bigint("credential_revision",{mode:"bigint"}).notNull(),credentialFingerprint:text("credential_fingerprint").notNull(),
 actorSessionHash:text("actor_session_hash").notNull(),sessionKeyId:text("session_key_id").notNull(),providerSubject:text("provider_subject").notNull(),
 creator:jsonb("creator").notNull(),observedAt:timestamp("observed_at",{withTimezone:true}).notNull(),expiresAt:timestamp("expires_at",{withTimezone:true}).notNull(),
 auditId:uuid("audit_id").notNull(),resultHash:text("result_hash").notNull(),creationTransactionId:bigint("creation_transaction_id",{mode:"bigint"}).notNull().default(sql`txid_current()`),
},(t):ParityExtraConfig[]=>[
 parityPrimaryKey({name:"publishing_tiktok_creator_review_pk",columns:[t.id]}),
 parityUnique("publishing_tiktok_creator_review_tenant_unique").on(t.workspaceId,t.id),
 parityIndex("publishing_tiktok_creator_review_account_idx").on(t.workspaceId,t.accountId,t.observedAt),
 parityCheck("publishing_tiktok_creator_review_bounds_ck",paritySql.raw('''+json.dumps(check)+''')),
 parityForeignKey({name:"publishing_tiktok_creator_review_workspace_fk",columns:[t.workspaceId],foreignColumns:[identityWorkspaces.id]}).onDelete("restrict").onUpdate("no action"),
 parityForeignKey({name:"publishing_tiktok_creator_review_actor_fk",columns:[t.actorUserId],foreignColumns:[users.id]}).onDelete("restrict").onUpdate("no action"),
 parityForeignKey({name:"publishing_tiktok_creator_review_audit_fk",columns:[t.auditId],foreignColumns:[identityAuditEvents.id]}).onDelete("restrict").onUpdate("no action"),
 parityForeignKey({name:"publishing_tiktok_creator_review_account_fk",columns:[t.workspaceId,t.accountId],foreignColumns:[publishingAccounts.workspaceId,publishingAccounts.id]}).onDelete("restrict").onUpdate("no action"),
 parityForeignKey({name:"publishing_tiktok_creator_review_credential_fk",columns:[t.workspaceId,t.credentialId],foreignColumns:[publishingCredentialVault.workspaceId,publishingCredentialVault.id]}).onDelete("restrict").onUpdate("no action"),
]);\n'''
(root/'docs/slowlane/backend-completion-20261115/proposals/publishing32-schema.ts.txt').write_text(s)
