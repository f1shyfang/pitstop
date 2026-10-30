# Brand core hardening checkpoint

Date: 26 October 2026. Scope: the focused domain and HTTP changes listed below, based on the preserved integration candidate `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`. Recovered Brand source reference: `6ef23b1ccb7881a88ee68d87336e3164ec075e59`; recovery handoff: `91e1190b8a2fba9f8f786edbe67cf6d5ba767f54`.

This checkpoint implements only locale-independent rule normalization, pronunciation confirmation invalidation when the stored brand name changes, and bounded JSON request handling. It does not accept a Brand delivery step or full release.

## Changes

- Rule identity uses NFC, collapsed whitespace, and locale-independent lowercase. Display wording remains trimmed and otherwise preserved.
- Profile edits and explicitly applied extraction suggestions clear pronunciation confirmation metadata only when they change the stored brand name. A same-name patch/extraction preserves confirmation; clearing the name invalidates it.
- Brand JSON uses a 64 KiB streaming byte limit. Oversize input is canceled and returned as HTTP 413 with `VALIDATION_ERROR`; UTF-8 decoding is fatal. Identity's shared mutation guard retains its 16 KiB default and accepts an explicit positive safe `maxBytes`; Brand passes 64 KiB.

## Verification

- Independent source review: **SOURCE PASS** on the exact file hashes below.
- Native Node check: `node /workspace/scratch/1d65b2d3179d/core-review-native.cjs` — PASS. It extracts the changed reader, shared guard, and normalization functions into a native harness. It covered exact 64 KiB split multibyte UTF-8, empty-body behavior, over-limit cancellation and 413, malformed JSON/UTF-8 400s, default/custom guard limits, invalid limits, origin/MIME checks, and Unicode normalization.
- The native harness is a focused function check, not a Vitest, actual Next route, database, browser, upload, or provider run. Vitest/typecheck and actual route/database coverage were not run in this environment. The corresponding Vitest regressions are present in the changed files below.

## Exact source hashes

| File | SHA-256 |
| --- | --- |
| `apps/web/src/lib/api/route.test.ts` | `4070270250364dc5e0ab402069ad65b245cc02a722a6b97694b43ab5a78d3464` |
| `apps/web/src/lib/api/route.ts` | `e65affaae2d085f569cb5a039fadf2494841422ada7c4bcdafe8892793b99b1a` |
| `apps/web/src/modules/brand/application/brand-service.test.ts` | `680c5fd7897feec5da88eb974962f4e1a9400ce4b7c0271dcbc401dc133b42c3` |
| `apps/web/src/modules/brand/application/brand-service.ts` | `cb4a0697cdc713c020e2f93acbf0990c79642c58dc9d4cb939beafd54f6ba6c7` |
| `apps/web/src/modules/brand/domain/model.ts` | `a7ea548b20c3516d1cc0cf5db6eb6d3c0228c30bb85753259075e3f29e6c40df` |
| `apps/web/src/modules/brand/presentation/http-route.test.ts` | `0daebaffd3f5b8c3c8141df90f897e9da298a6006a69099bfedb246e38e97503` |
| `apps/web/src/modules/brand/presentation/http.test.ts` | `5ececda3d3ab55052d3623cddb384031c24f9b64dc73917e39ffa37cf8cb60e2` |
| `apps/web/src/modules/brand/presentation/http.ts` | `81e72f6cc61a9db113e18b664fe4d848d7dac088ba38cdddbd5c84ccf65ace18` |
| `apps/web/src/modules/brand/presentation/runtime.ts` | `83f20fbd29210c12a3455ec2c038f98e9154a260264f147ec43af3bf843a5931` |

The file hashes are for this focused source checkpoint; rerun them after any subsequent edits or integration changes.
