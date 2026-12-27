# Local Brand Kit extraction pilot

This development-only pilot covers the review and correction signals from [#17](https://github.com/f1shyfang/pitstop/issues/17), now tracked by [#15](https://github.com/f1shyfang/pitstop/issues/15). PDF processing uses the local development server. The existing website refresh remains separate. Neither flow enables social generation.

## Try a permissioned PDF

1. Use an isolated development checkout and local database with current migrations. Follow [local development](development.md) for authentication. Bind the development server to loopback and set `APP_ORIGIN` to its exact origin. Use a loopback PostgreSQL `DATABASE_URL` without query parameters.
2. On Linux, verify availability of `/usr/bin/bwrap`, `/usr/bin/prlimit`, `/usr/bin/pdftotext`, `/usr/share/poppler`, `/usr/lib` and `/usr/lib64`. Bubblewrap must support unprivileged user namespaces and disabling nested user namespaces. The pilot has no unconfined fallback.
3. Set the server-only `BRAND_PDF_WORKSPACE_ID` to one designated workspace UUID. Restart development, sign in as an authorized member, select that workspace and open the Brand profile. The PDF section stays hidden without a matching local configuration. Production rejects PDF processing.
4. Select an authorized, unencrypted text PDF up to 2 MiB. Review the document rights and confirm permission to process it in this workspace. Choose **Review PDF**. Only the review action sends the bytes. The application does not save the PDF or write profile values during extraction.
5. Compare each suggestion with the original document and the current profile. Repeated identical values collapse. Different values remain unselected until a reviewer chooses one. Edit the selected value and explicitly save or skip each field. Each save updates the shared profile immediately. Adding a voice suggestion as a Do rule requires its own decision. Closing the review discards remaining suggestions and leaves prior saves in place.
6. Confirm the saved profile and current revision. A revision conflict requires a new review. Use the existing revision-guarded editor to correct or remove saved values. Remove `BRAND_PDF_WORKSPACE_ID` and restart to disable the pilot. Removal does not undo earlier writes.

The parser expects one complete labelled value per line, such as `Name: North Studio`, `Summary: Modular desks`, `Product: Birch desk`, `Audience: Home offices`, `Colours: Navy and cream` or `Voice: Use direct language.` It ignores unknown headings. Scans, complex layouts, multiline assertions, graphic identity, OCR and general document understanding remain unsupported. Check for lost qualifiers when text wraps. Missing labels are not evidence that a field should be cleared.

## Isolation and access

The preview endpoint checks workspace membership and profile revision before and after extraction. It checks origin, declared type, permission attestation and actual streamed size. Responses are private and non-cacheable. The Linux parser receives bytes on stdin, with an empty environment, isolated namespaces, no network outside its namespace and read-only runtime mounts. The process has a 256 MiB address-space limit, three CPU seconds, five seconds elapsed time and 64 KiB output limits. At most one parse runs per loaded module. Unsupported, incomplete or oversized documents produce no suggestions. Parser diagnostics stay private.

Reviewed values use the normal authenticated Brand profile and rule mutations with revision checks, idempotency and user provenance. The rights checkbox is a per-request attestation. It supplies no durable proof of rights and grants no downstream processing or public-output permission. No PDF document, source URL or fabricated extraction job is attached to the profile. Production requires separate approval of upload isolation, malware controls, retention, audit evidence and operational capacity.

## Verification

Use a loopback PostgreSQL control database with database creation permission and pgvector available. Set `TEST_DATABASE_URL_UNPOOLED` to a `postgres://` or `postgresql://` URL on `127.0.0.1` with an explicit port, no query string and a database name beginning with `test_`. The native test creates and drops a random database. Missing prerequisites or skipped tests leave verification incomplete.

```sh
pnpm --filter web exec next typegen
pnpm --filter web exec tsc --noEmit --incremental false
VERIFY_BRAND_PDF=1 pnpm --filter web exec vitest run --maxWorkers=1 \
  src/modules/brand/application/brand-service.test.ts \
  src/modules/brand/client/brand-client.test.tsx \
  src/modules/brand/client/pdf-review.test.tsx \
  src/modules/brand/evaluation/extraction-review.test.ts \
  src/modules/brand/infrastructure/pdf-extractor.test.ts \
  src/modules/brand/infrastructure/safe-website-extractor.test.ts \
  src/modules/brand/presentation/pdf-preview.test.ts \
  src/modules/brand/presentation/pdf-review.postgres.test.ts
```

The native fixture simulates Clerk, blocks external HTTP calls, reads a real synthetic PDF through Bubblewrap and Poppler, and exercises the deployed route handlers against a fresh migration chain. It verifies that preview creates no profile, only the corrected name persists, replay is idempotent and both stale and revoked reads fail. The website fixture uses synthetic DNS and HTTP responses, accepts a sourced name and replaces a worldwide delivery claim with a narrower user correction. The client tests use jsdom.

## Metrics and permissioned study

Use `summarizePdfPilot` in `apps/web/src/modules/brand/evaluation/extraction-review.ts` for assessed PDF attempts and `summarizeReviews` for completed single-answer website reviews. Keep approved source data private. Each completed review supplies the original suggestions, only the values the reviewer retained, and one rating per assessed draft. Use `approved: null` for a rejected profile and supply no draft ratings. The functions return counts and ratios without field values. The UI shows temporary per-review counts and sends no analytics.

| Measure | Calculation |
| --- | --- |
| PDF coverage | Reviewed documents divided by reviewed plus unsupported documents |
| Conflicts | Fields with multiple distinct candidates, counted once per field and review |
| Acceptance | Accepted profiles including corrections divided by completed reviews |
| Unchanged | Accepted profiles where every proposal retained an offered value |
| Corrections | Count of retained values outside the offered choices, also divided by accepted profiles |
| Omissions | Declined fields on accepted profiles, separate from corrections |
| Rewrite rate | Drafts rated `rewrite` divided by all drafts rated `usable`, `minor_edits` or `rewrite` |

Missing denominators yield `null`. In the synthetic four-document metric fixture, one input is unsupported, one review resolves conflicting names, one edits the proposed voice and omits colours, and one rejects the profile. The expected totals are 3/4 coverage, 2/3 acceptance, one correction and 1/3 drafts needing rewrites. These scripted results only check the formulas.

For a permissioned user study, record the workspace, document rights, retention decision and named reviewer before collecting inputs. Sample different industries, layouts, conflicting facts, unsupported files and websites. Track unfinished reviews and technical failures separately from rejections. Have reviewers verify every retained assertion against its source. Collect independent draft ratings against each saved profile revision with separate approval for any generation or spend. Report denominators, exclusions and reviewer disagreements by source. No real-user acceptance, live quality or rollout approval is claimed here.
