# Verify private Brand media and reviewed field edits

## What this covers

Two different photos reveal accidental reordering. Two different recordings distinguish the originally confirmed pronunciation from its replacement. The test follows an exact version through the Creative upload and verification routes, Brand attachment, ordering, confirmation, Planning capture and subsequent changes. It reads the old and current snapshots separately. Retrying the original removal and confirmation after later edits returns the original receipts. Substituting a new revision under the removal key conflicts.

The owner can still use a library asset after detaching a Brand link. An unrelated user cannot read it. A member can read the four assets while authorized. After membership removal, preview issues no redirect and access issues no signed URL. A signed URL issued before removal can remain valid for up to 120 seconds. The test checks usage after upload and verifies that changing associations or reading them does not add storage charges.

## Byte and database checks

- The private storage adapter uses the real SDK to sign multipart and read requests. A local request handler holds the bytes and recognizes the exact signed URLs. It checks the four payloads, expiry, versions and manifest errors. The application probe accepts known bytes and MIME types only.
- A separate FFmpeg run decoded the 1-pixel PNGs to opaque white and black and the two mono WAVs to 8,000 samples each, with 440 and 660 positive cycles. The sanitized evidence includes a digest of the external source and decoder manifest. No remote bucket, live CORS, production decoder execution in the upload flow, provider credentials or remote generation were used.
- The initial fixture tests exposed a shared buffer and a typed-array assertion mismatch. The corrected fixture copies the bytes. The independent checks on `7f8d455030372b09a654db69bb0284eef02be82c` and `0e8a8f0eb87e828725c112a85a701d8ccaf66f0f` covered the original and distinguishable fixtures. Their checks overlap.
- The mounted 46-entry PostgreSQL run on `84662cb6b1c00d0f137d6959eb30c4631cc2410a` passed both cases. The earlier three-suite run passed 26 cases, including historical schema coverage. The database returned to the same allocation with no extra sessions or test schemas. The later changes affect only the verifier.
- Route generation, TypeScript and scoped Biome passed. Of 432 portable cases, 406 passed. Twenty-five database cases were gated in that run and one S3-specific version deletion case does not apply to the R2 adapter. Node syntax and scoped Biome also passed for the final verifier.

## Signed-in browser checks

The [sanitized results](evidence/w02-brand-private-media-lifecycle/w02-brand-reviewed.log.gz) cover six isolated runs. The initial run exercised the core profile and a second session without enabling the field cases. The next run encountered a 401 in the first session. Using the verified second session exposed a stale verifier expectation after the concurrent edit. The editor requires the user to inspect the newer saved value and choose **Apply my draft to the reviewed version**. The verifier now checks that Save stays disabled until then and that applying the draft alone leaves the saved revision unchanged.

Two further runs hit short cold-start locator timeouts. The final verifier allows 45 seconds for a locator assertion. On `4f2e5a4b9c51a0cc3dd8403a292e162637b2e3aa` both sessions read the same profile at revision 18, while the separate workspace remained at revision 0. All 15 fields saved, cancelled without a write and preserved oversized drafts after rejection. The concurrent save advanced revision 33 to 34. The stale save returned 409. The explicit retry used 34 and the persisted read returned 35 with both edits. Browser errors were empty. Each run cleaned up its local instance, test organization and user.

This browser sequence covers the text controls. The byte checks use the mounted routes separately. These tests do not establish live storage, a deployed workflow or the separate Brand Kit. No production code changed.

## Independent check

The final [verification archive](evidence/w02-brand-private-media-lifecycle/) includes sanitized counts and the [six source hashes](evidence/w02-brand-private-media-lifecycle/source-sha256.json). Independent review of `4f2e5a4b9c51a0cc3dd8403a292e162637b2e3aa` against `360a17b919019173e603b5782a2133f03fc9dd90` passed 35 focused checks. These included same-field and different-field conflicts with the actual editor. The first independent test expected a combined accessible name after saving. It passed after using the field locator that the browser verifier uses. The reviewer checked the supplied database and browser evidence separately. Test counts overlap across runs. Raw browser captures, signed URLs, test identities and profile values stay outside this archive.
