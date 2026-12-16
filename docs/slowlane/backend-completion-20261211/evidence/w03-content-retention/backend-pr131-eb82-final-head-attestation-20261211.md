# PR131 integrated exact-head attestation

PASS for clean committed head `eb82fd9f39de17655b5f9df9d8a66edd26be1f3b`, actual main `4827ac70aafaf04f8029d83e1bfcf807a02a6c43`. The ancestry-only integration `503c0a9126fc539fef05fe12a1c2b0a12dd7f3b0` has the identical whole Git tree as independently reviewed5f5884900993d06d09027ba12b9ed79ad0e363b5. Actual main4827 has the exact inherited950 tree. The final delta from5f58 is exactly five documentation/evidence metadata paths, with no source changes.

Reverified all18 source manifest hashes, all20 native and11 portable/type/build packaged raw artifacts against both compressed and decompressed SHA256. All81 prior SQL/snapshot files, complete35-entry migration journal and native baseline are unchanged against actual main. All112 original obligation objects, ordering, counts, agreed deferrals, retained crosscuts and acceptance rules equal the previously reviewed5f58 backlog. No whole-obligation acceptance is introduced.

The unchanged bounded evidence remains78 portable/7files and6 native cases, types/build PASS with controlled media/probe, backend-only, approved notBefore-clock and sequential archive/delete qualifications. No new tests, database/provider/browser effects were performed. Original5f58 CI success is parent-reported; fresh eb82 exact-head CI, including both native jobs, remains a separate merge gate.

Minor retained historical metadata: backlog.method still describes its older547 reconciliation/pending129 checkpoint, while source_pin/source_delta/merge_gate and explicit merge records identify current4827 correctly. This is stale historical prose, not a source or obligation integrity defect; it does not change the disposition above.

Integrity details: /tmp/backend-pr131-eb82-final-integrity-20261211.json.
