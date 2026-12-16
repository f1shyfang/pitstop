# Exact-head timeout repair attestation — PASS

Read-only committed-object inspection, no tests/effects. PR126 a4c68605 and query16cd4685 retain exactly the approved single-case repair, SHA256 ccd611468c8aab9c05f8cf8efbe334c91a31432ad7a54a578b34945d5508e46b. Against their respective prior reviewed heads aaaf9704 and9cd7b63d, each adds only this one test delta and five evidence files. There are no production, migration, snapshot, journal, baseline, workflow or other test changes. Thus prior manifests/history coverage remains unchanged outside the explicitly reviewed Creative test.

Both heads package the reviewed independent report verbatim, bounded repair JSON and three compressed raw logs. Each decompressed log matches its original persistent raw bytes and SHA256; exact results are in /tmp/backend-pr126-query-timeout-head-integrity-20261211.json. Repaired local one-case39.46s proof preserves12 not selected; this does not claim whole13 local rerun. Hosted12pass/1timeout and unmodified local1pass39.70s remain retained. No exact hardware-cause claim or product-timeout waiver appears.

Source/evidence integrity PASS. Full new-head hosted CI remains a separate merge gate. Query is still stacked; actual-main restack/integration needs its own final-head CI/attestation.
