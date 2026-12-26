# Offline Brand Kit extraction review

This check covers the review and correction signals from [#17](https://github.com/f1shyfang/pitstop/issues/17), now tracked by [#15](https://github.com/f1shyfang/pitstop/issues/15). It runs without a provider, real website, customer files or database. Both journeys use the existing Brand service with its in-memory test repository.

Run from the repository root with Poppler's `pdftotext` on PATH. A missing binary skips the PDF case and leaves that evidence incomplete.

```sh
pnpm --filter web exec vitest run --maxWorkers=1 \
  src/modules/brand/application/brand-service.test.ts \
  src/modules/brand/evaluation/extraction-review.test.ts \
  src/modules/brand/infrastructure/safe-website-extractor.test.ts
```

## What the fixtures verify

- The website extractor receives synthetic DNS and HTTP responses. The reviewer applies the suggested title, declines a worldwide delivery claim and saves a narrower summary. The title keeps its extraction provenance and the correction records the actor.
- Poppler reads a synthetic PDF with selectable text. The offline parser recognizes six labelled lines for name, summary, product, audience, voice and colours. It ignores unknown labels and rejects duplicate, empty or oversized values. The reviewer narrows the audience and saves selected fields as user input. Voice becomes a rule only after a separate decision. A stale correction fails and the current Brand context contains the reviewed values.
- Neither source updates the initial profile during extraction. The tests grant no permission for generation.

## Metrics

Call `summarizeReviews` from `apps/web/src/modules/brand/evaluation/extraction-review.ts` separately for `website` and `pdf`. Use one row per completed review. Supply the original proposals, only the reviewed values that the user accepted, and one rating per assessed draft. Record a rejected profile with `approved: null` and no drafts. Keep raw inputs private. The result contains only a source label and aggregates.

| Measure | Calculation |
| --- | --- |
| Acceptance | Accepted profiles including corrections divided by completed reviews |
| Unchanged | Accepted profiles where every proposal survived verbatim |
| Corrections | Count of changed proposed fields on accepted profiles, also divided by accepted profiles |
| Omissions | Count of declined fields on accepted profiles, separate from corrections |
| Rewrite rate | Drafts rated `rewrite` divided by all drafts rated `usable`, `minor_edits` or `rewrite` |

A missing denominator yields `null`. The single website and PDF scenarios each accept one profile with one correction. Scripted ratings yield 0/2 and 1/2 rewrites respectively. These numbers exercise the formulas. No real acceptance or content quality has been measured.

## Open validation

Keep the PDF helper confined to trusted fixtures. It does not implement upload handling, malware isolation, OCR, general layouts or logo extraction. The website adapter supports only title and description. Before production use, validate an isolated ingestion path with permissioned documents, scanned pages and conflicting fields. Record extraction failures alongside review coverage, require a workspace reviewer to approve every change and collect independent draft ratings against the saved revision. Keep brand facts, files and draft text out of aggregate reports.
