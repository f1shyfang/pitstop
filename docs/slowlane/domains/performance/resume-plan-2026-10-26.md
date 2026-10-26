# Performance resume plan — 2026-10-26

Status: planning only. Fresh independent GPT-6.1 Sol medium review PASS; root approval and explicit implementation GO remain required. Author: this existing Performance coordinator, GPT-6.1 Sol medium. No Luna implementation or source changes are authorized by this document. Earlier PRD/spec/implementation-plan gates are preserved; the historical after-start plan review remains documented honestly.

## Exact base, access and isolation

Target branch: MichaelF/performance-resume-20261026, starting at reviewed report **8a7ffb1490083691cf30dc832d5750bbdfe4a7d0** on MichaelF/slowlane-recovery-integration. Root reports app-source **5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98** under that report. Remote report ref was independently verified through the connected GitHub API. Root's combined542PASS/76SKIP, build/typecheck, Clerk5PASS and Billing7PASS are relayed baseline evidence, not tests run by this chat or acceptance of the proposed changes.

Actual Bash execution works from / with login:false. Existing checkout /workspace/scratch/a05df1a341d3/fastlane-proj is clean on MichaelF/performance-planning-20261026 at **16120fa95c318be6ce7f9a47b0c8038a39c3ae4e**, ahead of origin/main1. Origin hostname/path were verified as github.com/f1shyfang/fastlane-proj without printing the URL or credentials. No readable runtime network-policy file was found in the checked standard /etc,/opt,/usr/local/share or explicit workspace policy paths; no policy/auth/proxy/CA settings were changed.

Git fetch origin MichaelF/slowlane-recovery-integration was rejected by network policy at https://github.com:443. The exact report commit is absent from this checkout and other accessible scratch fastlane-proj object stores. Therefore the required local worktree **/workspace/scratch/a05df1a341d3/resume-performance-20261026 has NOT been created**, and no other local base was substituted. Main owns metadata reconstruction: this coordinator will not invent a reconstruction script or rewrite repository metadata. The connected GitHub API remains usable for source inspection and this remote planning-only checkpoint. Root must provide normal permitted Git access or make the exact reviewed object available before local worktree creation/implementation. Do not claim a local worktree, local commit, dependency install or successful Git push that did not occur.

Both existing planning and published handoff branches remain unchanged. Original handoff branch MichaelF/slowlane-performance points to docs handoff **c0a1bf75ae103c9563aad62d844e3f02da60925c**, with runtime checkpoint **da2cc674d84074d06b45b1868d525e94086338d9**. The new remote resume branch must be created only if absent, at the exact report base, and receive only this plan file. Local resume name/path were checked absent; do not overwrite if either appears later. No active child writer exists; a fresh independent read-only Sol medium plan reviewer is permitted.

## Source evidence and staleness audit

At exact report8a7ffb:
- infrastructure/source-configuration.ts and source-connection.ts return404: the interrupted da2 files are NOT in the reviewed integration tree.
- provider-adapter.ts blob **e40b7978fca170175c6e82f675a1cb8684346039** retains the existing ProviderConnection shape and real Meta/YouTube transports.
- Domain brief blob c5ff637effa90ba97dfc34964a4fec90b17d7e68; PRD e33a7ccb585a1c13edee8c091f760003bc53b86c; tech spec3f867f5adda18e58eb974d6ce2dc7cc6bade8b44; reviewed implementation plan dfcca09e7a5d612f3791fa7cc11894ee31bf0ec2; gate disposition ba7f0f0f1525f5f9056bacb2da7553464847d7c9; apps/web/AGENTS.md af3b7c84114bafeee578bf1adff2ef74af2cc6a2 were read. Latest root ownership, central contracts and this narrow scope supersede historical pending assumptions; do not rewrite earlier artifacts/gates.

At da2:
- source-configuration.ts blob **26ddbf63607c33b015d8fb06bfd9a33e12e879a2** has strict binding schemas excluding state and a separate configuration with state.
- source-connection.ts blob **d6cea0350153dca2c93d748e6dd066c95aab7604** currentBinding returns the whole validated configuration including state. Parsed credential binding excludes state, so sameMetricsSourceBinding always differs in the valid active path. This is a confirmed source-level defect, not an executed test result.
- Its expiry check accepts malformed dates because Date.parse(invalid)<=now is false; current factory also lacks an explicit context.workspaceId/pin.workspaceId check before calling supplied configuration/owner callbacks.
- Blindly porting da2's required ProviderConnection revision/protocol fields would break older consumers/fixtures in the reviewed baseline. Do not merge da2 wholesale or label it reviewed.

## Single independent owned work package after review and explicit root GO

Port/fix only pure source/connection identity validation and deterministic transport/factory tests, keeping all persistence and shared runtime work separate. This bounded package is independently testable with injected callbacks and fake transports; it does not claim end-to-end configured metrics ingestion.

Exact source-write allowlist:
1. apps/web/src/modules/performance/infrastructure/source-configuration.ts — NEW: strict domain-local binding/configuration/credential validation and explicit projections.
2. apps/web/src/modules/performance/infrastructure/source-connection.ts — NEW: dependency-injected same-AppTx/genuine-service-context factory and pure verify callback forwarding.
3. apps/web/src/modules/performance/infrastructure/provider-adapter.ts — existing: only directly associated provider connection identity guards/projection compatibility. Preserve existing ProviderConnection consumers, endpoint semantics, metric definitions and constructor composition unless separately approved; no new required fields across unrelated callers.

Exact new direct test files:
4. apps/web/src/modules/performance/infrastructure/source-configuration.test.ts.
5. apps/web/src/modules/performance/infrastructure/source-connection.test.ts.
6. apps/web/src/modules/performance/infrastructure/provider-identity.test.ts.

Existing provider-adapter.test.ts is a regression run target, not a planned write target. No other new files are authorized. This plan file is the only planning artifact changed.

### Required behavior and limits

- Distinguish strict binding identity (no state or credentials), strict configuration (binding plus active/disabled state), and strict credential envelope (binding plus secret/expiry). Validate each and explicitly project configuration to identity before comparison. Do not merely drop arbitrary unknown fields to make equality pass.
- Valid active configuration plus the exactly matching owner credential must resolve successfully. Disabled/missing configuration never calls the credential resolver. Changed workspace/source/configuration revision/upstream revision or metadata must not be treated as equal.
- Preserve the actual AppTx and genuine ServiceWorkspaceContext object through every supplied callback. Validate context workspace equals pinned workspace before reading configuration or resolving credentials. This factory does not mint/check a fake Actor, impersonate services, open transactions or duplicate Identity authorization.
- Validate credential expiry as strict parseable timestamp or explicit null under owner policy; invalid/expired dates and blank/control-bearing tokens fail closed with static sanitized errors. No token in logging, metadata, fixture output, browser response or exception text.
- YouTube Analytics v2 uses protocol-fixed Pacific reporting days (America/Los_Angeles), including DST. It needs verified Publishing account/channel identity and actual analytics scope from its owner; no fictional per-channel API version/timezone fields. Official references: https://developers.google.com/youtube/analytics/dimensions and https://developers.google.com/youtube/analytics/reference/reports/query .
- Meta Ads uses Advertising-owned account identity and verified ad-account timezone_name provenance. Require an explicit supported-version policy and authoritative account-zone evidence; no guessed UTC, latest-version literal, permissive version-regex-only authority, or fallback to Publishing Instagram credentials. Missing metadata/provider configuration is unavailable. The validator may validate timezone syntax and evidence shape but cannot establish provider truth: current authority comes from the actual owner callback.
- Domain-local discriminants: publishing_social/youtube/youtube_analytics_v2 versus advertising/meta/meta_ads_insights. Keep Performance source UUID, upstream account UUID, external provider subject and credential identity distinct. Reject mismatched owner/provider/returned identity; preserve full metadata/evidence equality independent of object property order.
- Factory accepts actual root-provided owner ports, configuration reader and Meta version policy as dependencies. It must not claim an injected fake port is a configured production integration. Existing production wiring is not changed in this slice.
- Prefer a validated connection projection assignable to the reviewed baseline ProviderConnection over changing all callers to da2's required fields. A validator cannot prove queue/run persistence fencing: current config/owner revision storage, per-page stale commits and policy revocation remain a root-coordinated subsequent package, not silently solved here.

## Proposed cross-domain interfaces for root approval (no shared edits)

Performance proposes domain-local typed callbacks taking (tx:AppTx,context:ServiceWorkspaceContext,binding), with owner resolve returning verified identity+opaque upstream revision+ephemeral credential/expiry and verifyBinding returning current-authority boolean without secret exposure. Configuration current(tx,context,sourceId) must return current source identity/state/revision from authoritative persistence. Use existing producer contracts where possible; root decides exact adapters and centrally owned service facade. Publishing owns social credential/account resolution, Advertising owns ad accounts, and Identity owns current service authorization. Performance does not implement those producer stores/verifiers.

Meta supported API-version configuration and provider-verified timezone/revision evidence must be supplied by root/owner domains. No new environment key or shared version-policy default is introduced by this plan. Billing9806 typed unconfigured policy/workspaceSummary and Identity95/684 stay centrally owned. New source persistence/revisions, SQL reservations/journal/snapshots, canonical metadata reconstruction, current-head retirement, worker wiring and account credential rotation are dependencies for a later explicit ownership package, not writes allowed here. No migration0013 reservation is inferred.

## Sequence, review and tests

1. Close this plan's fresh independent GPT-6.1 Sol medium review with exact reviewed commit/blob and source evidence. Record findings/dispositions within this same document. Root then approves plan and grants explicit implementation GO; until then stop.
2. After root restores exact-base local Git availability, create only the named new worktree/branch (abort if collision), preserving old branches. Install real dependencies only if root resource coordination permits; no .env copy/symlink, no competing install, no production DB/provider call.
3. GPT-6 Luna high implements only the six-file allowlist. Start with regression exposing da2's active-state mismatch; then explicit projection and strict validation. No retrospective tests or model substitution.
4. Cheap tests cover valid matching active resolution; disabled/missing no-secret-read; every identity/pin/context mismatch; nested metadata change and property-order equality; unknown fields; malformed/expired expiry; invalid token; Meta policy denial/zone/evidence failure; YouTube without account version/zone and Pacific DST transport range; source/account distinction; exact tx/context callback forwarding; revision change between resolve and verify; sanitized failure and missing owner capability; no provider HTTP when invalid. Existing transport fixtures must continue passing without weakening their assertions.
5. Allowed focused command after root GO/resource permission:
   pnpm --filter @repo/web exec vitest run src/modules/performance/infrastructure/source-configuration.test.ts src/modules/performance/infrastructure/source-connection.test.ts src/modules/performance/infrastructure/provider-identity.test.ts src/modules/performance/infrastructure/provider-adapter.test.ts --maxWorkers=1
   Use installed scoped Biome on only changed files. This command is proposed, NOT executed during planning. Native/PGlite/browser/full-suite/typecheck-heavy batches are NOT authorized here; root schedules those. No external credentials or database is needed for this pure package.
6. Fresh independent GPT-6.1 Sol medium reviews the exact implementation pin; Luna high fixes confirmed findings. Report actual focused evidence and unresolved production/dependency gaps. Root alone integrates and grants all-domain acceptance.

## No-overlap and current blockers

No source writes, source tests, dependency install, environment copy, database or provider operation occurred in planning. No shared Billing/Identity/Publishing/Advertising, API routes, UI, source schema/repository, worker, canonical SQL/journal/snapshot or metadata script changes are in scope. Original handoff/planning branches remain unchanged. Root owns integration/acceptance and producer changes.

Hard current setup blocker: GitHub Git transport is policy-blocked and exact report object is unavailable locally, preventing the requested exact-base local worktree. Remote GitHub planning checkpoint can be recovered independently, but local checkout/base must never be misrepresented. No dedicated usage/capacity tool is exposed; fresh requested reviewer availability must be verified, with no substitute if launch fails. No implementation GO or completion is implied.

## Fresh independent plan review — PASS

Reviewer: /root/resume_plan_independent_review, freshly launched explicitly gpt-6.1-sol, medium, fork_turns=none; no substitution. Exact reviewed checkpoint **f20363db5157c569d166bfbc07c958a1ff584527**, plan blob **655ab19ce1e1d00a45543a892370a626820e8d31**. Verdict **PASS**, no required amendments/findings. This status/provenance update changes no technical plan requirement.

The reviewer independently compared the checkpoint to exact report8a7ffb and found only the allowed plan file. It inspected baseline provider blob e40b7978fca170175c6e82f675a1cb8684346039, archived configuration26ddbf63607c33b015d8fb06bfd9a33e12e879a2/connectiond6cea0350153dca2c93d748e6dd066c95aab7604 and baseline Identity service089f43984e842115c263a99607482566d4627f0c, plus prior specification and reviewed plan. It confirmed the state-comparison, expiry and context-workspace findings and approved the six-file compatibility-preserving validation scope.

Disposition: no blocking plan findings to fix. Exact-base local Git availability remains blocked as documented; root approval and explicit implementation GO are still prerequisites. Actual producer ports, source persistence and per-page runtime fencing remain separate dependency work. Reviewer made no writes, installed no dependencies and ran no tests. No implementation/code/native/browser acceptance is inferred.
