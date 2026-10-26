# Native CI — final independent source review

Date: 26 October 2026 UTC. Implementation author `/root/native_ci`: explicitly GPT-6 Luna high. Independent reviewer `/root/native_ci/native_ci_review`: explicitly GPT-6.1 Sol medium, fork none.

Final verdict **SOURCE PASS**, no actionable findings. This verdict supersedes the initial workflow context placement, which failed before any hosted job. It covers the final step-scoped `job.services.postgres.ports[\'5432\']` lookup, validated mapped port, explicit loopback-only URLs written to GITHUB_ENV, exact branch-limited push trigger, PR/dispatch triggers, immutable action pins, read-only permissions and disabled checkout credential persistence. The reviewer verified all four exact hashes below.

| File | SHA-256 |
|---|---|
| `.github/workflows/brand-kit-native.yml` | `32d2dd69e1a4e7ea9cb3bc066e9a38918a6edb46283f884cd8926cfe5e0c2080` |
| `apps/web/scripts/verify-brand-ci-database.mjs` | `3c713379df9f8fed8caf6756dd34d5a2425d48417f3e3985281e6d2910a1797a` |
| `apps/web/scripts/verify-brand-ci-database.test.mjs` | `85d2a14325cd0d4adc6862e9746d7124ae4253d40341ae5aec0d3db7e4381583` |
| `docs/slowlane/domains/brand/native-ci.md` | `b7dad052b90ced0a845083590c85527606080faacd08410080e1c1dc944b7266` |

The guard suite passes 5/5; syntax, Biome, YAML and structural context assertions pass. actionlint/act are unavailable locally. The author checked official GitHub context availability guidance and the independent reviewer confirmed step env permits the job context. Source approval is separate from hosted migration/test results.

Published correction: `6a930fa98b4c9a393b78bd06b99d2e5614397516`. Hosted run: https://github.com/f1shyfang/fastlane-proj/actions/runs/40323158917 . No DB, provider or release pass is inferred from this source verdict.

## Public extractor acceptance extension

Fresh independent reviewer `/root/native_ci/native_ci_review` (explicit GPT-6.1 Sol medium, fork none) returned **SOURCE PASS**, no actionable findings, for the following updated boundary. Author remains GPT-6 Luna high. Fixed example.com URL, real default extractor, no injected transport, explicit opt-in gate only in the final exact-file workflow step, original/source/time/size assertions and truthful scope documentation were inspected. The earlier four-file verdict still covers unchanged database guard/helper tests; these hashes supersede workflow/docs bytes.

| File | SHA-256 |
|---|---|
| `.github/workflows/brand-kit-native.yml` | `5d9488afbdd697cdc7219b7450836dc37d6e6999c592e0541f9bb2a15852dfb5` |
| `apps/web/src/modules/brand/infrastructure/safe-website-extractor.public-acceptance.test.ts` | `60796d805c895a73c594088124241eb237696c14e46318fa046dba6e2fc23bee` |
| `docs/slowlane/domains/brand/native-ci.md` | `7e908ac62bc94f548587b6508dd44d258740bca1ac983d982a88101e85866d9b` |

Ungated local test: one skip. No public fetch or durable scheduler acceptance is claimed until actual hosted execution.

## Independent public-check scheduling

A further Luna high amendment names the dependency installation step and permits only the final public extractor check after an unrelated suite failure, provided dependencies succeeded and cancellation has not occurred. All native failures remain fatal; no continue-on-error exists. Fresh independent `/root/native_ci/native_ci_review` Sol medium returned **SOURCE PASS**, no actionable findings, on workflow SHA `ccbd9f43cd63a8ea3829397d7f87a44465fed9eae6e55d203d21e4ec6573994d` and native-ci.md SHA `24b663fb4ebc9329b10e3ddb37475e71fe3c0ac188587d6ae238350d10827c39`. The public test remains unchanged at60796d805c895a73c594088124241eb237696c14e46318fa046dba6e2fc23bee. YAML condition assertions passed; ungated local test skipped without a request. This updates scheduling source approval, not actual extraction acceptance.
