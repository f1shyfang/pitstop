# Website assistance source review

Date: 26 October 2026 UTC. Independent reviewer `/root/creative_review`, Sol medium as dispatched. **Current verdict: SOURCE PASS after independent fix re-review** for the exact ten-file slice recorded in the final manifest below. The original NEEDS CHANGES disposition is preserved as history. No implementation edits. This is source/security review and deterministic local verification, not Step 3, database, scheduler, real website fetch, browser, or production acceptance.

Authority: full verified Brand Kit PRD, specification and implementation plan read in the preceding consumer review; section 9/Step 3 requirements applied here. Preserve their original verified hashes and full-scope acceptance gates.

## Required change

**P2 — decoded HTML/text is not bounded to 2 MiB.** `safe-website-extractor.ts` checks wire Buffer size, then returns `new TextDecoder("utf-8", { fatal: false }).decode(response.body)` without checking decoded UTF-8 byte size. A permitted 2,097,152-byte body of invalid byte `0xff` becomes 6,291,456 UTF-8 bytes of replacement characters and is passed into metadata parsing. The specification explicitly bounds both response/body and decoded HTML/text to 2 MiB. Reject malformed UTF-8 using fatal decoding, or enforce the decoded byte ceiling before parsing. Add a regression at the extractor boundary with malformed bytes and an exact-limit valid multibyte body. Existing oversized tests only exercise wire bytes. The Node decoder expansion was independently reproduced locally; no network/provider call was needed.

## Confirmed source safeguards

- Every fetch/redirect is validated for HTTP(S), ports 80/443, no credentials, public resolved IPv4/IPv6 addresses, and no HTTPS downgrade; three redirects maximum. Mixed public/private DNS answers fail closed. IPv4-mapped IPv6 inherits IPv4 checks; special, documentation, transition and metadata ranges are rejected.
- Concrete Node transport pins an approved address in lookup, disables connection-agent reuse, preserves the hostname for HTTPS SNI and default certificate verification, sends no credentials, and does not use a second unrestricted resolver. The local HTTP test proves pinning; no real TLS/provider acceptance is inferred from it.
- The wire response streams into a strict 2 MiB byte cap. Unsupported compression is rejected with identity-only request encoding. DNS is bounded to five seconds within the 15-second total request/redirect budget; concrete transport has a wall-clock destruction timer as well as idle timeout. Parsing is bounded by the body size; actual 15-second end-to-end live fetch acceptance remains unperformed.
- Internal invocation requires the actual `brand.jobs.run` service capability before candidate lookup; supplied controls are strict one-job only. Claims and completion/failure writes use fresh workspace authorization and initiating membership checks; network I/O runs outside the transaction. The inspected existing repository dependency uses same-workspace membership candidate joins, 60-second leases, maximum two attempts, claim token/status/live-lease fencing. These source observations are not native concurrent race evidence.
- The default schedule gate is false unless `BRAND_REFRESH_SCHEDULE_CONFIGURED === "true"` AND the service capability configuration validates purpose, printable 32–256 character token and allowed scopes. A token alone cannot activate refresh. Documentation correctly calls the marker an explicit deployment assertion and leaves actual scheduler creation/acceptance and retention policy blocked.
- The invocation script accepts an exact endpoint, HTTPS except loopback development, no credentials/query/fragment, rejects redirects, uses a 20-second abort budget and one job. It prints no token, URL, job ID, raw response body or provider error. No secrets were read, printed or used during review. Package script only invokes this bounded CLI; it does not create a schedule.
- Retention cleanup is explicitly uninstalled; the proposed seven-day result policy is disabled. Operations guidance preserves active jobs and the 24-hour receipt/admission-history floor and accurately records missing actual scheduling/isolated acceptance.

## Executed verification

```sh
pnpm --filter @repo/web exec vitest run src/modules/brand/infrastructure/safe-website-extractor.test.ts src/modules/brand/infrastructure/brand-refresh-runner.test.ts src/app/api/internal/brand/refresh-jobs/route.test.ts --no-file-parallelism
```

**3 files passed; 16 tests passed; 0 skipped; 1.24 seconds**, actual local Vitest 4.1.12. Tests use controlled extractor/runner/auth adapters plus a real loopback HTTP server for transport pinning. Route tests replace the wrapper/composition; no actual shared-route authentication or database acceptance is claimed. Local Node decoder reproduction: 2 MiB `0xff` input -> 6 MiB decoded UTF-8.

## Exact reviewed-byte manifest

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/infrastructure/safe-website-extractor.ts` | `07db7766199e4d4c7a167dfb22cfe6a9780564e31a4603fc7e3880a8ca0c43c8` |
| `apps/web/src/modules/brand/infrastructure/safe-website-extractor.test.ts` | `ed4d1c2c6d82ee8f073529197838a4f0fb1a13cb8434431c5172df1159e4f11f` |
| `apps/web/src/modules/brand/infrastructure/brand-refresh-runner.ts` | `0f61ffdad90fb14227f26e4dfa7eb94c5d6c243cac49ddea0cff2c7e982a84ec` |
| `apps/web/src/modules/brand/infrastructure/brand-refresh-runner.test.ts` | `de9db053d1b5ff4f6b67fee4dd33fd8922bcf1d20dbb5b6130998ff68e4b3765` |
| `apps/web/src/app/api/internal/brand/refresh-jobs/route.ts` | `7f36b69dc537b6dcce0d20b14d3c47fffbe004a070d532027afc6e1a68697223` |
| `apps/web/src/app/api/internal/brand/refresh-jobs/route.test.ts` | `49523c175fb8d9190562b401653658e0fff31ab78d180d09fabeec8087fca7a1` |
| `apps/web/src/modules/brand/presentation/runtime.ts` | `6b9103bd7f3ad90768c60cf2d1edfea529449a5c657e0ef617d63e2d4267796e` |
| `apps/web/scripts/brand-refresh-runner.mjs` | `895b1595ad12331457182e44a0bd69177b556d960e380e03dbdc0cd18887c25c` |
| `apps/web/package.json` | `08f05aff828d00adeb4dce481c05be84eb7ffd0fb8d6b6b46708cdbb0e65298a` |
| `docs/slowlane/domains/brand/website-refresh-operations.md` | `9e8fc3b957880440cdb07b290e4b3704a85c7e933e6e7241c2915d3de6800925` |

Auxiliary read-only dependencies: `apps/web/src/lib/jobs/service.ts` and `apps/web/src/modules/brand/infrastructure/refresh-jobs.ts`; independently owned authorization/admission gates remain separate. Fresh independent re-review is required after the extractor fix.

## Final independent fix re-review — SOURCE PASS

Independently inspected actual revised extractor/test bytes. Fatal UTF-8 decoding now rejects malformed input before metadata parsing, with a bounded safe error. An explicit UTF-8 decoded byte check also enforces the 2 MiB ceiling. The new meaningful regression supplies a full 2 MiB invalid-byte body and an exact 2 MiB valid multibyte body; invalid bytes fail and the valid boundary produces the expected title suggestion. The original P2 is resolved. All other eight files exactly match the prior reviewed hashes; no additional source findings remain within this bounded slice.

Re-ran the identical three-file Vitest command above on the frozen revised source: **3 files passed; 17 tests passed; 0 skipped; 1.21 seconds**, Vitest 4.1.12. No source edits were made by this reviewer. This source verdict does not establish actual provider, native PostgreSQL, browser, scheduler, deployed configuration, or Step 3 acceptance. The default unavailable gate and missing schedule/retention acceptance remain explicit.

### Final frozen ten-file manifest

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/brand/infrastructure/safe-website-extractor.ts` | `d9325616b2db38d25cd26d693382e98fc796b4cd5da809c8576ba3d8d29b130d` |
| `apps/web/src/modules/brand/infrastructure/safe-website-extractor.test.ts` | `90c78992edfdb255ea416eb8066ed4f03381cff41f74c8df268a93b19fc070dc` |
| `apps/web/src/modules/brand/infrastructure/brand-refresh-runner.ts` | `0f61ffdad90fb14227f26e4dfa7eb94c5d6c243cac49ddea0cff2c7e982a84ec` |
| `apps/web/src/modules/brand/infrastructure/brand-refresh-runner.test.ts` | `de9db053d1b5ff4f6b67fee4dd33fd8922bcf1d20dbb5b6130998ff68e4b3765` |
| `apps/web/src/app/api/internal/brand/refresh-jobs/route.ts` | `7f36b69dc537b6dcce0d20b14d3c47fffbe004a070d532027afc6e1a68697223` |
| `apps/web/src/app/api/internal/brand/refresh-jobs/route.test.ts` | `49523c175fb8d9190562b401653658e0fff31ab78d180d09fabeec8087fca7a1` |
| `apps/web/src/modules/brand/presentation/runtime.ts` | `6b9103bd7f3ad90768c60cf2d1edfea529449a5c657e0ef617d63e2d4267796e` |
| `apps/web/scripts/brand-refresh-runner.mjs` | `895b1595ad12331457182e44a0bd69177b556d960e380e03dbdc0cd18887c25c` |
| `apps/web/package.json` | `08f05aff828d00adeb4dce481c05be84eb7ffd0fb8d6b6b46708cdbb0e65298a` |
| `docs/slowlane/domains/brand/website-refresh-operations.md` | `9e8fc3b957880440cdb07b290e4b3704a85c7e933e6e7241c2915d3de6800925` |
