# Brand typed schema prerequisite plan — 2026-10-26

Status: read-only fact-check complete; source correction requires main's bounded implementation grant. This is main metadata recovery prerequisite work, not resumed cloud Brand feature work or domain acceptance. No source/SQL/metadata writes, generation, full pull, test execution, row reads or database writes occurred.

## Evidence and scope

Pinned clean source: `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`, checkout `/tmp/slowlane-program-integration-20261025`. Files are abbreviated below:

- S = `apps/web/src/modules/brand/infrastructure/schema.ts`
- M = `apps/web/src/modules/brand/infrastructure/media-schema.ts`
- D = `apps/web/drizzle/0003_brand.sql`, SHA256 `0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea`.

Read all canonical 0000–0012 files for Brand names: Brand DDL occurs only in D; no later canonical Brand alterations/references were found. The adopted reviewed Billing 0012 does not modify Brand. Publishing draft 0013 remains excluded.

Evaluated actual seven exported tables with installed ORM 0.44.7 `getTableConfig` and `PgDialect.sqlToQuery`, using pinned checkout's node/tsx imports and explicit TSX_TSCONFIG_PATH; no Drizzle generation API was invoked. This exposed checks, FK actions/ordered columns, column definitions and indexes/uniqueConstraints separately.

Root-authorized cheap catalog reads used only `postgres://mf@localhost:5432/slowlane_test_schema_af9ace0`, PostgreSQL 18.6. Startup `PGOPTIONS='-c default_transaction_read_only=on'`, `psql -X`, and explicit `BEGIN READ ONLY` protected all queries; server returned transaction_read_only=on. Queried pg_catalog metadata only, never Brand rows. Saved focused receipt `/tmp/slowlane-brand-catalog-prerequisite-20261026.jsonl`, SHA256 `7e97d145a48a91f261a3a1dadda13044417607b0baad2c87584b371ded99093a`. It confirms 7 tables/66 columns, 6 PKs, 8 unique constraints, 8 FKs, 12 checks and 26 indexes total (14 backing PK/unique constraints plus 12 standalone). PostgreSQL 18 NOT NULL catalog constraints are excluded from those 34 non-NOT-NULL constraint counts; column nullability was checked separately. Billing's exclusive `slowlane_test_summary_20261026` was untouched; no root env or production credentials were read.

## Required correction matrix: unique object kinds

All current objects below are standalone `uniqueIndex` declarations; all targets are SQL UNIQUE CONSTRAINTS (with backing indexes). Preserve ordered columns. Use `unique(name).on(...)` rather than keeping a separately declared unique index. Constraint-derived backing indexes must not also be declared independently.

| Table | Current source kind/name and line | Canonical target kind/name | Ordered columns | SQL line |
| --- | --- | --- | --- | --- |
| brand_profiles | uniqueIndex `brand_profiles_workspace_uq`, S39 | unique constraint `brand_profiles_workspace_id_key` | workspace_id | D5 (inline UNIQUE; actual generated name confirmed in catalog) |
| brand_profiles | uniqueIndex `brand_profiles_workspace_id_uq`, S40 | unique constraint, same name | workspace_id,id | D14 |
| brand_rules | uniqueIndex `brand_rules_profile_kind_normalized_uq`, S72 | unique constraint, same name | profile_id,kind,normalized_text | D28 |
| brand_rules | uniqueIndex `brand_rules_profile_kind_ordinal_uq`, S77 | unique constraint, same name | profile_id,kind,ordinal | D29 |
| brand_promotions | uniqueIndex `brand_promotions_profile_uq`, S108 | unique constraint, same name | profile_id | D40 |
| brand_products | uniqueIndex `brand_products_workspace_id_uq`, S147 | unique constraint, same name | workspace_id,id | D56 |
| brand_products | uniqueIndex `brand_products_workspace_profile_id_uq`, S151 | unique constraint, same name | workspace_id,profile_id,id | D57 |
| brand_command_receipts | uniqueIndex `brand_command_receipts_scope_key_uq`, S180 | unique constraint, same name | workspace_id,actor_id,idempotency_key | D70 |

All canonical unique constraints use default NULLS DISTINCT, NOT DEFERRABLE, validated; current intent is compatible except kind and the single workspace name. Do not change M's five partial unique indexes into constraints; their predicates require indexes.

## Required correction matrix: checks

Rename ten existing checks, add one genuinely missing check, retain the matching media collection check. Existing expression bodies express the canonical semantics; no expression logic rewrite is needed. SQL `IN` is deparsed by PostgreSQL as `= ANY(ARRAY…)`, BETWEEN as two comparisons; text casts and parentheses in pg_get_constraintdef do not establish semantic drift.

| Table | Current check name / source line | Canonical name | Current → canonical expression | SQL line |
| --- | --- | --- | --- | --- |
| brand_profiles | `brand_profiles_revision_nonnegative`, S49 | `brand_profiles_revision_check` | revision >= 0 → same | D6 |
| brand_profiles | `brand_profiles_selling_mode_valid`, S51 | `brand_profiles_selling_mode_check` | selling_mode IN ('products','service') → same | D9 |
| brand_rules | `brand_rules_kind_valid`, S91 | `brand_rules_kind_check` | kind IN ('do','dont') → same | D22 |
| brand_rules | `brand_rules_ordinal_nonnegative`, S92 | `brand_rules_ordinal_check` | ordinal >= 0 → same | D25 |
| brand_products | `brand_products_revision_positive`, S161 | `brand_products_revision_check` | revision > 0 → same | D52 |
| brand_refresh_jobs | ABSENT (baseKnowledgeRevision column S202 has no check) | `brand_refresh_jobs_base_knowledge_revision_check` | absent → base_knowledge_revision >= 0 | D81 |
| brand_refresh_jobs | `brand_refresh_jobs_revision_positive`, S230 | `brand_refresh_jobs_job_revision_check` | job_revision > 0 → same | D82 |
| brand_refresh_jobs | `brand_refresh_jobs_attempt_count`, S234 | `brand_refresh_jobs_attempt_count_check` | attempt_count BETWEEN 0 AND 2 → same | D86 |
| brand_refresh_jobs | `brand_refresh_jobs_status_valid`, S238 | `brand_refresh_jobs_status_check` | status IN ('queued','running','succeeded','failed','dismissed','applied') → same | D83 |
| brand_media_links | `brand_media_links_usage_valid`, M72 | `brand_media_links_usage_check` | usage IN ('logo','product_image','general_photo','general_footage','past_ad','demo','pronunciation') → same | D102 |
| brand_media_links | `brand_media_links_ordinal_nonnegative`, M79 | `brand_media_links_ordinal_check` | ordinal >= 0 → same | D104 |
| brand_media_links | `brand_media_links_collection_valid`, M76 | same (NO CHANGE) | (usage='product_image' AND product_id IS NOT NULL) OR (usage<>'product_image' AND product_id IS NULL) → same | D108 |

Implicit canonical check names above are confirmed from the retained actual catalog, not inferred solely from naming conventions. Every canonical check is validated and NOT DEFERRABLE. The missing base revision check is a representable omission, not merely a naming mismatch.

## Confirmed matching objects: retain without modification

### Foreign keys

All eight names, ordered columns, referenced table/columns and actions match. All are MATCH SIMPLE, ON DELETE CASCADE, ON UPDATE NO ACTION, NOT DEFERRABLE, initially immediate and validated in the retained catalog. Source explicitly expresses cascade and obtains default no action from the ORM; no added action calls are necessary.

| Name | Source | From → target | SQL |
| --- | --- | --- | --- |
| brand_profiles_identity_workspace_fk | S44–48 | profiles(workspace_id) → identity_workspaces(id) | D15 |
| brand_rules_profile_fk | S86–90 | rules(workspace_id,profile_id) → profiles(workspace_id,id) | D27 |
| brand_promotions_profile_fk | S113–117 | promotions(workspace_id,profile_id) → profiles(workspace_id,id) | D39 |
| brand_products_profile_fk | S156–160 | products(workspace_id,profile_id) → profiles(workspace_id,id) | D55 |
| brand_command_receipts_identity_workspace_fk | S186–190 | command_receipts(workspace_id) → identity_workspaces(id) | D71 |
| brand_refresh_jobs_profile_fk | S224–228 | refresh_jobs(workspace_id,profile_id) → profiles(workspace_id,id) | D92 |
| brand_media_links_profile_fk | M57–61 | media_links(workspace_id,profile_id) → profiles(workspace_id,id) | D106 |
| brand_media_links_product_fk | M62–70 | media_links(workspace_id,profile_id,product_id) → products(workspace_id,profile_id,id) | D107 |

Unqualified short table names in this table all carry `brand_` except identity_workspaces. Do not add a Creative FK on asset_id, Identity users FK on actor_id/initiated_by, or PK on promotions: none exists in canonical D.

### Standalone indexes

All are btree, default ascending/default null ordering, no extra INCLUDE columns or opclasses; names and ordered columns match.

| Name | Ordered columns | Predicate / unique | Source / SQL |
| --- | --- | --- | --- |
| brand_rules_workspace_profile_idx | workspace_id,profile_id | none / false | S82 / D31 |
| brand_promotions_workspace_profile_idx | workspace_id,profile_id | none / false | S109 / D42 |
| brand_products_workspace_profile_active_idx | workspace_id,profile_id,archived_at | none / false | S142 / D59 |
| brand_command_receipts_created_idx | created_at | none / false | S185 / D73 |
| brand_refresh_jobs_workspace_profile_idx | workspace_id,profile_id,created_at | none / false | S219 / D94 |
| brand_media_links_workspace_profile_idx | workspace_id,profile_id | none / false | M32 / D110 |
| brand_media_links_product_idx | workspace_id,profile_id,product_id,ordinal | none / false | M36 / D111 |
| brand_media_links_collection_asset_no_product_uq | workspace_id,profile_id,usage,asset_id | product_id IS NULL / true | M42 / D112 |
| brand_media_links_collection_asset_product_uq | workspace_id,profile_id,product_id,asset_id | product_id IS NOT NULL / true | M45 / D113 |
| brand_media_links_collection_order_no_product_uq | workspace_id,profile_id,usage,ordinal | product_id IS NULL / true | M48 / D114 |
| brand_media_links_collection_order_product_uq | workspace_id,profile_id,product_id,ordinal | product_id IS NOT NULL / true | M51 / D115 |
| brand_media_links_pronunciation_one_uq | workspace_id,profile_id | usage='pronunciation' / true | M54 / D116 |

### Columns, PKs and other schema objects

All 66 column names, physical order, types/lengths, nullability and defaults match canonical D semantically. No column addition/type/default/nullability edits are needed. JSON object/array defaults in the typed declaration serialize to the canonical jsonb values; varchar vs character varying and timestamp with time zone vs timestamptz are aliases. No identity/generated columns, enum/sequence declarations, views, policies, RLS, triggers, expression indexes, storage options or schemas are declared by Brand D.

| Table | Column count | Source / canonical table block | PK | Defaults to preserve |
| --- | --- | --- | --- | --- |
| brand_profiles | 10 | S18–55 / D3–16 | id, `brand_profiles_pkey` | id gen_random_uuid(); revision 0; fields/pronunciation {}; selling_mode 'products'; created_at/updated_at now() |
| brand_rules | 8 | S57–94 / D18–30 | id, `brand_rules_pkey` | id gen_random_uuid(); created_at now() |
| brand_promotions | 5 | S96–119 / D33–41 | NONE | updated_at now() |
| brand_products | 10 | S121–163 / D44–58 | id, `brand_products_pkey` | id gen_random_uuid(); description/price_display ''; revision 1; created_at/updated_at now() |
| brand_command_receipts | 8 | S165–192 / D61–72 | id, `brand_command_receipts_pkey` | id gen_random_uuid(); created_at now() |
| brand_refresh_jobs | 16 | S194–242 / D75–93 | id, `brand_refresh_jobs_pkey` | id gen_random_uuid(); job_revision 1; status 'queued'; suggestions []; attempt_count 0; created_at/updated_at now() |
| brand_media_links | 9 | M16–81 / D96–109 | id, `brand_media_links_pkey` | id gen_random_uuid(); created_at now() |

Nullable columns: profiles.website/service_description; promotions.last_day; products.archived_at; refresh_jobs.adapter_version/lease_expires_at/claim_token/error_code; media_links.product_id. Everything else is NOT NULL. All unspecified defaults are absent. Primary key declarations already serialize to canonical conventional names; do not add duplicate named PK constraints.

## Minimal owned implementation package

After independent plan review and main grant, Luna may edit only:

1. S: replace `uniqueIndex` import with `unique` (no standalone unique indexes remain in S); convert the eight declarations above; rename the workspace-only object to `brand_profiles_workspace_id_key`; rename eight non-media checks; add `check('brand_refresh_jobs_base_knowledge_revision_check', sql`${table.baseKnowledgeRevision} >= 0`)` in refresh table extras.
2. M: rename the two media check names only. Keep all five partial unique indexes, two normal indexes and two FKs untouched.
3. One focused pure schema-parity test file, proposed `apps/web/src/modules/brand/infrastructure/schema-parity.test.ts`, if main wants durable regression coverage. Test actual getTableConfig from BOTH files against canonical object inventory, rather than a source-string mirror: eight uniqueConstraints with ordered columns/names; absence of the eight erroneous standalone indexes; all twelve checks including the missing base check; exact eight FKs/actions and twelve standalone indexes/predicates. Confirm seven tables/66 column definitions and PK/no-PK inventory. Canonical expected names should be tied to D's immutable hash and actual catalog receipt provenance; independent review must ensure tests reject the old declarations. Do not run native suites that write schemas under a read-only grant.
4. `docs/slowlane/verification/schema-drift.md`: update only Brand row with exact corrected source pin, verified complete scope and pure check results; preserve root-owned HOLD for journal/catalog/full integration gates. Say typed representable differences corrected only after independently verified implementation; do not mark metadata or Brand domain accepted. No handoff rewrite, unrelated docs or package changes.

No SQL migration, historical metadata, runtime repository, frontend, service, media behavior or domain feature changes belong to this package. Do not adopt any new cloud Brand branch or Publishing package.

## Verification and stop gates

- Before edits, freeze source and D SHA256; after edits assert D and all other canonical SQL hashes unchanged and only the four allowed files changed. Coordinate with root because another worker owns Publishing's typed corrections; never revert their work or combine scopes implicitly.
- Run the focused pure schema inventory test and scoped formatting/type verification with no environment-backed DB config; actual metadata inspection uses pinned packages. Existing unit checks may be selected if materially relevant, but whole native/combined suites are outside this prerequisite's scope and native scheduling remains exclusive to Billing.
- Independent Sol source review validates each matrix row, the added base revision check and all retained objects. No generation/pull permitted for this package merely because the overall metadata plan passed.
- Root's later metadata harness must include M explicitly and verify Brand prefix 0003 plus final 0012 catalogs; preserve NOT NULL/catalog-version distinctions and constraint ownership. No-op generation is supplemental only.
- Metadata harness requirements from main's plan PASS apply unchanged: declarations extracted under /tmp must resolve pinned local dependencies explicitly, and receipts must record Kit's ACTUAL chosen driver (pg preferred when installed), with registered execution gates using the matching driver. This Brand getTableConfig evaluation used no database driver; its catalog receipts used psql and make no Kit-driver claim.

Confirmed bounded delta: eight unique-index-to-constraint conversions (one renamed), ten check renames, one missing check addition. No other representable Brand drift was found across both typed files, immutable canonical SQL and the retained actual Brand catalog. Broader integration acceptance, Publishing/vault differences, unsupported deferrability outside Brand and domain feature completion remain root/other-owner obligations.
