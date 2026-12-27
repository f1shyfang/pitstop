# Studio reference drafting reconciliation

Compared the [closed #109 head](https://github.com/f1shyfang/pitstop/tree/4d6dd517654af5eb28603cda97572f1bb3b460af) with Studio [#228](https://github.com/f1shyfang/pitstop/pull/228) and the [#231 baseline](https://github.com/f1shyfang/pitstop/commit/a65db8eee687d047122f7c67b77dfcc2c2340e05). The [#16 requirements](https://github.com/f1shyfang/pitstop/issues/16) now roll up to [#15](https://github.com/f1shyfang/pitstop/issues/15).

| #109 capability | Current coverage and decision |
| --- | --- |
| X library search, filters, curator analysis, Unicode span correction, vector backfill | Dedicated library and curator workflows remain separate Dataset work. Browsability alone does not establish generation eligibility. Leave old migrations 0024 and 0025, endpoints and backfill jobs behind. |
| Choose a reference and inspect its structure | Studio already previews up to five eligible examples. Preserve line breaks, distinguish inspiration from evidence and let the reviewer exclude individual references. A single pinned X post would violate the two-example minimum. |
| Confirm company facts, override them per draft | The server loads approved Brand facts and rules. Keep them read-only here. Optional fact exclusions and run-specific fact confirmation still need Brand permissions and separate review. |
| Three X alternatives, editing, validation, acceptance and exact export | Keep Studio's versioned workflow, revocation checks and current worker. Do not introduce a parallel drafting API, worker or call allowance. Each paid operation still needs its own Billing quote and consent. |
| Historical quality screens | [Prior results](https://github.com/f1shyfang/pitstop/blob/4d6dd517654af5eb28603cda97572f1bb3b460af/docs/verification/post-library-pr109/findings.md) covered 30 briefs with model judges. Only 70 of 90 expected reference posts passed the format screen. They do not establish the current 50-brief, two-platform human review target. |

## Local verification

Run from the repository root with the pinned development tools.

```sh
pnpm --filter web exec tsc --noEmit --incremental false
pnpm --filter web exec vitest run --no-passWithNoTests src/modules/creative/social-posts/application/commands.test.ts src/modules/creative/social-posts/client/ src/modules/creative/social-posts/application/rag-preparation.test.ts
```

In a retrieval preview, select one or more examples and return to the brief. This clears the old preview locally without dispatching work. A new preparation quote carries only the excluded post IDs alongside the usual request fields. The user must approve the new price and review the new sources. Brand-only sends no exclusions. Recovery keeps its historical references fixed. Closing the editor discards exclusions.

The tests use mock services. Both modes remain off by default. Follow the [operator runbook](social-generation-runbook.md) for separately authorized staging.
