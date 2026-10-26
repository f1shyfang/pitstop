# Brand extractor initial targeted review

Dispatch provenance: independent targeted security review dispatched as `gpt-6.1-sol`, reasoning effort `medium`. Reviewed the current `apps/web/src/modules/brand/infrastructure/safe-website-extractor.ts` against the reviewed Brand technical specification. This is an early, partial review while the implementation is being refined; final integrated review remains required. No implementation code was changed.

| ID | Priority | Location | Finding and evidence | Disposition |
| --- | --- | --- | --- | --- |
| BR-EXT-REVIEW-1 | P1 | `apps/web/src/modules/brand/infrastructure/safe-website-extractor.ts:185–186` | Metadata regexes repeatedly rescan the remaining input for unterminated tags, producing quadratic synchronous parsing time. The exact meta expression took approximately 88 ms / 351 ms / 1,418 ms for 30 KB / 60 KB / 120 KB bodies made from repeated `<meta `. The exact title expression took approximately 2 ms / 50 ms / 201 ms for 7 KB / 35 KB / 70 KB bodies made from repeated `<title>`. These bodies are below the 2 MiB fetch cap. Fetch timers cannot interrupt synchronous parsing, so malicious HTML can block the worker far beyond the intended overall deadline. Use linear parsing and regression cases for repeated or unterminated tags. | Pending author fix and verification. |
| BR-EXT-REVIEW-2 | P2 | `apps/web/src/modules/brand/infrastructure/safe-website-extractor.ts:84–89` | The IPv6 public-address predicate permits reserved documentation range `3fff::/20`; the reviewed specification requires rejection of reserved destinations. Add an explicit rejection and regression coverage. This finding concerns destination-policy completeness rather than a demonstrated private-network reachability bypass. | Pending author fix and verification. |

Previously identified request absolute deadlines, bounded DNS waiting, and per-redirect scheme validation were present in the inspected snapshot; those changes are not independently signed off by this targeted review.

## Targeted fix recheck — 2026-10-24

Rechecked by the same independent reviewer originally dispatched as `gpt-6.1-sol`, reasoning effort `medium`. Source SHA-256 values for the reviewed snapshot:

- `apps/web/src/modules/brand/infrastructure/safe-website-extractor.ts`: `1dfd1910a26f4080579c8239531bcd3bcb82ae7263ba50be2c3722b04c9a5b46`
- `apps/web/src/modules/brand/infrastructure/safe-website-extractor.test.ts`: `557948fc431328634c83630a44f7c326e9f3c37a440ad8aa15b0413169d89233`

| ID | Recheck disposition | Evidence |
| --- | --- | --- |
| BR-EXT-REVIEW-1 | Resolved in reviewed snapshot. | Lines 190–201 limit opening-tag scans to characters before the next angle bracket and perform one closing-title scan after the first opening title. The regression includes the original 120 KB repeated meta-start and 70 KB repeated title-start patterns and passes. |
| BR-EXT-REVIEW-2 | Resolved in reviewed snapshot. | Lines 84–87 explicitly reject `3fff::/20`; the address-classification regression includes `3fff::1`. |

Also inspected request pinning, redirect checks, and deadlines. Requests use `agent: false` and a custom lookup supporting both Node callback shapes; each connection uses a previously validated address. Each redirect is validated again for HTTP(S), credentials, allowed ports and all resolved addresses, with a three-redirect cap and HTTPS downgrade rejection. The request has an absolute destruction timer as well as an inactivity timer; DNS waiting is limited to five seconds and extraction networking has a stricter 15-second total budget. No additional concrete SSRF, deadline, or parser issue was identified in this targeted recheck.

Validation: `pnpm --filter @repo/web test src/modules/brand/infrastructure/safe-website-extractor.test.ts` passed **7/7 tests**, exit 0, with no reported unhandled rejection. The fake-timer test attaches `.rejects` assertions before advancing timers (test lines 71–72 and 77–78), addressing the earlier unhandled-rejection report.

Evidence limits: the pinning fixture exercises the real Node HTTP transport against an ephemeral loopback HTTP server through a deliberately supplied pinned address; it directly tests `requestPinned`, bypassing the public-address guard to permit the local fixture. The other extraction and deadline tests inject the request or resolver dependencies. This proves neither a live public-provider call nor an HTTPS/TLS integration, and the hanging-response test does not itself exercise the real transport's hard deadline. Final integrated review remains required. No implementation code was changed by this recheck.
