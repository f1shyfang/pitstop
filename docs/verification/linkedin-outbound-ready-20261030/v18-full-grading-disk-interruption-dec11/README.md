# Retained v18 full-grading disk interruption

This is historical incomplete evidence from frozen commit 755eeb4ccf317baed1a5968085a2186216e725c1 (outbound tree a830720783952393cde4922fe98532c1159dcfd46170fe30ba96bf5819377df4), archived on 11 December 2026. The v18 source is superseded by v21.

The application phase completed 180 generation operations / 540 texts, 120 matching independent validation trials, 70 context-cache proofs and 120 validation-cache proofs with zero application failures. Both factual ledgers are preserved.

Full grading stopped on disk exhaustion: 175 of 180 shards completed, four shards retained partial checkpoints, and the last shard was never dispatched (179 actual dispatches). The preserved files contain 526 final score vectors, 1,056 grader outputs, 19 adjudications, 1,075 unique successful response IDs and matching completed receipts, plus four unresolved started receipts. Six final dimension values are 1; the other 2,098 are 2. No recorded final value is 0. These partial scores are not a passing full result.

The actual frozen transport rejected redispatch of all four unknown receipts in an offline probe with zero provider/checkpoint calls. Requests lacking durable outcomes cannot safely resume. No existing grade or receipt was cleared, changed or rerun. The normal final full scorer never ran; there is no release acceptance or enabled release attestation.

The archive preserves exact original application, entire grading batch, logs, factual ledgers, and matching executed runner/helper/frozen-module bytes. The helper composite and individual source pins match the execution manifest. Current collector source is intentionally excluded because it changed after this run and is not represented as executed evidence. The original full batch files retain their original status fields and incomplete contents. Archive metadata and the audit explain the interruption without rewriting them.

All contexts are synthetic; no environment file or secret was read. No bytes from the active v21 cohort are included.
