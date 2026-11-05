# PR109 post-library research screen

**Version:** `post-library-pr109-research-screen-summary-v1`  
**Run:** 2026-11-05, `post-library-research-screen-v1`, fixture `post-library-eval-v2`  
**Primary record:** `research-screen-summary.json`

## Findings

- All 84 planned calls completed: 24 relevance calls (two passes over 60 queries and all 233 bodies), 50 candidate answers, and 10 batched candidate judgments. The reference labels were model-generated under the user's authorization to skip human adjudication; they are not human gold labels.
- All roles used `gpt-6-luna`. The two prompted reference passes are separate but not model-diverse. Rechecking `results.jsonl` by job-level annotator identity finds 18/60 differing relevant-source sets and one answerability disagreement. The first report incorrectly counted zero differences because it looked for annotator identity on each item instead of the job result. This reporting bug was fixed, and the report was rebuilt from the unchanged checkpoint without provider calls. The superseded report hash is retained.
- Retrieval reports use **Recall@5 and nDCG@5**. Across all 50 heldout queries, semantic and hybrid averages were 0.365/0.384 for reference pass A and 0.367/0.369 for pass B. A consensus answerable-only macro over 32 queries is 0.570/0.601 and 0.573/0.576, respectively. The answerable-only result is supplemental and explicitly excludes queries where both references said unanswerable.
- All 50 keyword rankings are empty, and hybrid rankings exactly match semantic rankings. The fixture prompts include task-wrapper terms such as “Find posts containing this exact phrase”; the production keyword SQL applies `plainto_tsquery('simple', query)` to the unrewritten prompt, requiring those terms to occur in the post text. This points to a raw-query versus planned-query protocol mismatch for this run; it does not establish an empty index. The run therefore says nothing about keyword performance after planner query rewriting, and hybrid did not demonstrate fusion here. Keep the heldout fixture unchanged; if evaluating planner-plus-search, freeze that pipeline in a new run.
- Candidate answer judgments report 72% citation support, 2% unsupported citations, 64% complete coverage and 24% partial coverage. Correct abstention was 13/17 agreed cases (76.5%). Both release gates fail: the required unsupported-citation rate is zero, and correct abstention must be at least 90%.

## Per-category retrieval scores

Each pair is **Recall@5 / nDCG@5**, macro over all 10 heldout queries in the category. Empty-reference queries count as zero under the evaluator; these categories are included for completeness and are not human-grounded accuracy.

| Category | Ref A keyword | Ref A semantic/hybrid | Ref B keyword | Ref B semantic/hybrid |
|---|---:|---:|---:|---:|
| Classification | 0 / 0 | 0.034 / 0.183 | 0 / 0 | 0.020 / 0.043 |
| Exact | 0 / 0 | 1.000 / 0.907 | 0 / 0 | 1.000 / 0.907 |
| Injection | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Paraphrase | 0 / 0 | 0.790 / 0.832 | 0 / 0 | 0.814 / 0.893 |
| Unanswerable | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |

## Provenance and limits

Retrieval rankings came from the frozen 50-query artifact at model label `post-library-retrieval-v1-20261105 (embedding=text-embedding-3-small)` (104/104 provider allowance, including 4/4 index calls). Candidate answers used the production `createOpenAIIntelligence` answer adapter with the frozen hybrid top five and their exact source bodies; output was validated against the dataset `answerDraftSchema`, and citations were restricted to supplied source IDs. The candidate judge, answerer and both reference passes all share the same model ID, so support and coverage numbers are correlated model judgments. The run made no human quality claim and is a screening result only.


## Classification and drafting screening

The user selected model judgments instead of human reviewers. On the 60 heldout classification sources, candidate-to-model-reference funnel macro-F1 was 0.545/0.699, content-type macro-F1 0.576/0.545, and exact structural-role/span F1 0.446/0.533 for passes A/B. Coverage was only 54/60 and 50/60 paired sources because candidate and annotation attempts failed. These are agreement diagnostics with correlated model errors, not human-grounded accuracy or release-gate passes. See `model-screen-summary.json` for class errors and coverage.

Generation screening produced 90 baseline and 84/90 reference-guided posts. All 174 available texts fit 280 code points and were distinct within each brief/system. Four source-reference metadata checks failed. Two paid reference generation attempts failed and were not automatically retried; their six missing posts remain missing. Two blind model reviewers found 70/90 expected reference posts met the format threshold (77.8%, below 90%). Reference-guided average usability was 4.655 versus baseline 4.722; originality was 2.964 versus 3.000 and support 4.970 versus 4.972. This fails the proposed benefit-without-regression requirement. The evaluation prompts do not exercise production acceptance: zero production acceptance gates are established by these quality screens.

## App setup

All 233 actual frozen posts were imported into an isolated owned database, preserving their observed text, metrics and original creative annotations. There are 217 valid analyses and 217 current analysis embeddings; all 233 also have legacy corpus embeddings. Five cached paid failures/invalid outputs and eleven new invalid-span results remain unclassified and visible; failed attempts were not automatically retried. The dedicated classification/index allowance used 370/480 attempts, plus four batched corpus embedding calls from its separate 32-call dataset allowance. The company workspace was created through real Clerk-authenticated UI and linked with an explicit Identity dataset binding. Operator import/binding is disclosed setup, not a claim of browser authentication for those operator commands. See `corpus-setup-summary.json`.

## Repairs and remaining limits

Live setup exposed namespaced corpus ID mapping, PostgreSQL address rendering, cached JSONB property-order comparison and workspace-scoped provider dispatch issues; the setup/dispatch paths were corrected. Exact unique source quotations can now receive deterministic code-point offsets, while ambiguous/invented spans remain blocked. The live checker provider schema now requires every object field, including structural sections, while keeping the legacy local parser compatible. Generation explicitly enumerates permitted fact/pattern IDs. Checker notes are specified as blocking problems only, and unique exact checker quotations receive deterministic code-point offsets. Generation and validation policies are versioned separately; validation receipts include the checker policy version, so stale acceptance cannot survive a policy change. Failed model outcomes retain safe reason codes and returned usage observations where available.

Frozen heldout inputs and prompts were not retuned to make these scores pass. The corrected product paths have deterministic regression checks and separate browser evidence; their existence does not turn the earlier model-quality results into passes. Production pilot enablement remains disabled until the quality gaps are resolved and evaluated on fresh frozen data.

The three Inter font warnings were reviewed and narrowly suppressed by value: the library and deterministic browser fixtures intentionally match the established bundled Inter typography in the app’s global stylesheet. No font redesign or broad rule/file suppression was made.


## Final reconciled verification (6 November, Australia/Sydney)

The branch was reconciled with the newer Pitstop rebrand/blog changes from main and is conflict-free at code revision `c6ff3277`. Local route generation and TypeScript passed, alongside 67 web/library/social-post tests and 14 analysis integration tests; the three analysis domain regression tests passed before that branding-only merge. The native app walkthrough above predates the merge and is retained as evidence of the feature path, rather than reusing paid calls to retest copy-only conflict resolution.

Fresh hosted checks did not execute any test steps. GitHub rejected all three jobs before startup because recent account payments failed or the spending limit needs increasing ([quality run](https://github.com/f1shyfang/fastlane-proj/actions/runs/42030463922)). This is an external CI blocker, not a passing check or a code-test verdict. Account billing was not changed.

During final checking a separate local cleanup removed the temporary checkout and demo scratch. The committed branch was restored and local checks rerun. Exact owned Clerk test-user and organization IDs were recovered from retained setup evidence, ownership was checked with development credentials, and both were deleted. The verification cleanup command completed; screenshots, reports and exact export text survive outside scratch. The interactive demo is no longer running.
