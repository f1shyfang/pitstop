# X and LinkedIn dataset acceptance

**Decision on 26 December 2026 · Hold both platforms.** At `a65db8ee`, the [product epic](https://github.com/f1shyfang/pitstop/issues/15) records pipeline delivery and leaves [#25](https://github.com/f1shyfang/pitstop/issues/25) acceptance open. Neither platform has a reproducible held-out extraction report, reconciled costs or named approval in the reviewed evidence. This review used local fixtures and existing records only. It authorizes no external processing, reuse, spend or rollout.

## Held-out scorecard

The [acceptance criteria](superpowers/specs/2026-10-26-social-post-dataset-prd.md#4-acceptance-and-evaluation) require **at least 50 canonical posts per platform plus repeat appearances**. These are annotated recording occurrences. The [social drafting evaluation](verification/social-posts/rag.md) uses a separate sample of briefs.

| Measure | X | LinkedIn | Acceptance evidence |
| --- | --- | --- | --- |
| Frozen recordings and canonical posts | Split missing | Split missing | Counts, manifest hash, annotation and adjudication versions |
| Occurrence precision and recall | Unscored | Unscored | Each ≥95% per platform, with matched, extra and missed counts |
| Readable text accuracy | Unscored | Unscored | ≥95% micro accuracy, character totals, errors and per-post distribution |
| Coverage and deduplication | Gold counts missing | Gold counts missing | Layout, scroll speed, readability, unsupported cases, splits, merges and duplicate precision/recall |
| Unsupported observations and falsely complete bodies | Unchecked | Unchecked | Zero of either, with timestamped evidence for every post |
| Cost, latency and correction effort | Unreconciled | Unreconciled | Actual currency totals, per video minute, processing times and reviewer minutes |

Missing denominators prevent confidence intervals and pass decisions. No missing value counts as zero.

## What the available evidence measures

- **X · 30 October.** The [recording check](verification/x-rag-20261030/committed-vod-verification.md) and [receipt](verification/x-rag-20261030/committed-vod-result.json) cover one second of a 410.42-second recording. Four observations yielded three marked complete and one partial. A reviewer approved one. Nine provider attempts included one extraction, four classifications and four indexing, search or answer calls. The ten-call ceiling supplies no currency cost.
- **X · 4 November.** The [processing manifest](../vods_to_process/processed/2026-11-04%2022-39-20/manifest.json) reports 378 selected frames in 612.57 seconds, 424 observations and 358 distinct automated records. Of those records, 151 were marked complete (42.18%), 206 partial (57.54%) and one unreadable (0.28%). These fractions describe output composition. Missed posts cannot be counted from the output. The final resumed run used 57 external calls. Earlier attempts are uncounted.
- **X · indexing.** [Four embedding batches](verification/x-rag-20261030/all-233-native.json) indexed 233 imported records, with zero batches on repeat. The later [admission receipt](../vods_to_process/processed/2026-11-04%2022-39-20/production-admission-receipt.json) adds 151 to reach 384 eligible at that checkpoint. Admission for Relay does not validate extraction or grant new uses. The subsequent live answer check stopped on workspace lock contention.
- **LinkedIn.** The [recording inventory](verification/x-rag-20261030/committed-vod-verification.md#source) lists a source, but the check used only X. No paired LinkedIn annotations and predictions, coverage counts or attributable spend were found. The [production browser handoff](plans/datasets-production-handoff.md) demonstrates a synthetic workflow. Neither that workflow nor X results establish LinkedIn performance.

## Complete the evaluation privately

1. Freeze the split before tuning. Record platform, recording hashes, canonical groups, repeated occurrences, sampling limits, scoring version, model and prompt versions. Include fast and slow scrolling, collapsed and incomplete posts, quote posts, threads and article previews. Preserve failed recordings and cap truncations in coverage.
2. Follow the [matching specification](superpowers/specs/2026-10-26-social-post-dataset-tech-spec.md#8-evaluation-tests-and-operations). Annotate identity, representative frame, normalized body box, time intervals and transcription. The [offline evaluator](../packages/datasets/src/evaluation.ts) matches by platform, frame and both overlap scores ≥0.5, maximizing total temporal overlap. Review the returned ID pairs for identity conflicts separately. Its input lacks canonical groups and explicit completeness. Mark only fully visible, readable bodies for character scoring and track partial, unreadable and empty cases separately.
3. From the repo root, set `ANNOTATIONS` and `RESULTS` to approved private paths outside Git. Use the [input format](dataset-pipeline-operations.md) and at most 500 gold and 500 predicted occurrences per recording. Keep raw data and row-level matches private.

```sh
pnpm --filter @repo/datasets exec vitest run src/evaluation.test.ts
pnpm --filter @repo/web --silent dataset:evaluate "$ANNOTATIONS" > "$RESULTS"
```

4. Sum per-platform counts before dividing. Precision is matched / predicted and recall is matched / gold. Compute `max(0, 1 − total character errors / total gold characters)` after NFC and CRLF normalization. Missed readable bodies count as deletions. Leave empty denominators unscored. Bootstrap whole recordings within platform, documenting interval level, seed and replicates. Report line-break errors, false completeness, unsupported fields, canonical duplicates and per-post scores separately. The row-level CLI alone cannot produce these or the intervals. The aggregate scorecard below handles annotated identities, duplicate counts and recording intervals.
5. Reconcile each platform's vision, classification and embedding receipts, retries, unresolved attempts, worker runtime, storage and transfer against approved dated prices and invoices. Separate query costs. Record source minutes, cost per source minute and per approved canonical post, processing latency and reviewer correction time. Keep unresolved charges visible. Never infer a bill from an attempt count.

**Offline check at this revision.** Four evaluator tests passed. A synthetic CLI check used one recording per platform with three gold occurrences (two readable four-character bodies and one unreadable), one matching prediction with a substitution and one spurious prediction. Each yielded one match, one extra, two misses and five errors across eight characters. Empty cross-platform rows returned null rates. This checks scoring arithmetic only.

## Generate a private aggregate scorecard

Use the [scorecard](../packages/datasets/src/scorecard.ts) after annotating the frozen recordings. It reads a single local JSON document, performs no network or database operations and prints only aggregate metrics. It never grants permission or releases a platform. Keep both files outside Git and set `MANIFEST` and `REPORT` to separate absolute paths.

```sh
pnpm --filter @repo/datasets exec vitest run src/evaluation.test.ts src/scorecard.test.ts
pnpm --filter @repo/web --silent exec tsx scripts/dataset-scorecard.ts "$MANIFEST" > "$REPORT"
```

This input extends the recording annotations above with identity, visibility, review and receipt data. It has a separate schema from the row-level evaluator. The following synthetic example shows one recording. Include all recordings in one document, with unique recording IDs and one platform per recording.

```json
{
  "schemaVersion": 1,
  "recordings": [
    {
      "recordingId": "example-1",
      "platform": "x",
      "durationMs": 60000,
      "status": "processed",
      "gold": [
        {
          "id": "a", "canonicalId": "post-1", "frameId": "frame-1",
          "box": { "x": 0, "y": 0, "width": 1, "height": 1 },
          "ranges": [{ "start": 50, "end": 500 }],
          "text": "Demo", "body": "readable", "layout": "standard", "scroll": "rapid"
        }
      ],
      "predictions": [
        {
          "id": "b", "canonicalId": "group-1", "frameId": "frame-1",
          "box": { "x": 0, "y": 0, "width": 1, "height": 1 },
          "ranges": [{ "start": 50, "end": 500 }],
          "text": "Demi", "adjudicatedId": "post-1", "unsupported": false, "falseComplete": null
        }
      ],
      "receipt": { "currency": "USD", "knownMicros": 2500, "unresolvedAttempts": 0 }
    }
  ]
}
```

- Supply up to 1,000 recordings and up to 500 occurrences per side per recording. Use `x` or `linkedin`. Keep gold annotations on `failed` and `truncated` recordings as well as `processed` ones. Times are integer milliseconds within the recording. Occurrence IDs must be unique on each side within a recording.
- Give each canonical group a stable ID across recordings within its platform. Gold `canonicalId` values reflect human grouping. Prediction `canonicalId` values reflect the system's grouping. On each prediction, supply the independently adjudicated gold canonical ID in `adjudicatedId`, or `null` for unassigned predictions. Unassigned predictions count as extras. Matching requires the annotated identity in addition to the frame and overlap rules.
- Use `readable` only for fully visible, nonempty transcriptions. Other body labels are `empty`, `partial`, `collapsed`, `unreadable` and `unsupported`. Text may be null for these or for missing prediction text. Layouts are `standard`, `quote`, `thread`, `article` and `other`. Scroll speeds are `slow`, `rapid` and `other`.
- A reviewer marks a prediction with `unsupported` if any field lacks evidence and `falseComplete` if missing text is presented as complete. Use `null` for unchecked decisions. The report separates observed defects and unchecked predictions.
- Supply a receipt summary for each recording, or `null` if unavailable. Use nonnegative integer millionths of one currency per platform, including retries and allocated infrastructure charges. Count unresolved attempts separately. The known subtotal and unresolved count reflect supplied receipts only. Missing receipts or unresolved attempts suppress final cost and cost per source minute. A zero amount requires evidence of zero cost.

Read `scores` as pooled counts and rates. For each canonical post, the scorer combines the errors and character counts across all readable appearances. It reports the number of posts below 95% accuracy and the 10th, 50th and 90th percentiles. Percentiles use the lower order statistic at index `floor(q × (n − 1))`. The 95% percentile intervals for precision, recall and character accuracy resample recordings with replacement 2,000 times using seed 2501. A metric needs two recordings contributing to its denominator. Replicates with empty denominators are omitted and the valid count accompanies each interval.

Duplicate precision and recall count unordered occurrence pairs grouped together. A true pair requires both occurrences matched and grouped together on both sides. Extras remain in the predicted denominator and misses in the gold denominator. Splits count matched gold groups assigned to multiple predicted groups. Merges count the reverse. Empty denominators produce null rates.

**Synthetic CLI check.** Two one-minute recordings per platform, including a failed recording, gave one match and one miss per platform. One substitution and four deleted characters yielded five errors across eight characters. Two synthetic X receipts totaled 5,000 USD millionths. Missing LinkedIn receipts yielded null costs. Both decisions stayed on hold. These figures check arithmetic only. Line-break attribution, timestamp evidence, costs per approved post, latency, reviewer time, rights and signoff still require independent evidence.

## Rights confirmation and signoff

Complete a private record **for each platform, workspace and manifest**. Record a named person, UTC date, decision, scope, expiry and evidence reference for every row. Leave uncertain permissions blocked. Keep private content, provider secrets and reviewer contact details out of Git.

- [ ] The data-rights owner confirms the authority and terms for each source, including incidental feed content, storage and internal review. Record separate decisions for named external processors, indexing, retrieval, export, commercial reuse, public use and attribution. An uploader declaration alone is insufficient.
- [ ] The workspace administrator verifies membership and role limits for raw recordings and frames. Operations verifies retention, withdrawal, dependent revision suspension, erasure and tombstone replay after restore.
- [ ] Before any paid trial, engineering and funding owners sign the exact models, handling terms, cumulative currency and call caps, stop conditions and reconciliation owner.
- [ ] The annotation lead and reviewer check the frozen split, adjudicate ambiguous matches, verify post evidence and review corrections, duplicate decisions and eligibility exclusions. Attach defect counts and unresolved exceptions.
- [ ] Engineering supplies the scorecard, versioned run and receipt references, and evidence for access denial, replay, deletion and recovery. Product and data leads record acceptance or remediation for every miss.

| Platform | Rights and operations | Budget and engineering | Reviewer and adjudication | Product decision |
| --- | --- | --- | --- | --- |
| X | Pending | Pending | Pending | Hold |
| LinkedIn | Pending | Pending | Pending | Hold |

Record only approved aggregate evidence in the epic. Any social generation pilot still needs its own [workspace and mode approvals](social-generation-runbook.md).
