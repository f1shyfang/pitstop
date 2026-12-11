# V16 bounded quality preflight

This archive preserves two complete v16 generation diagnostics and the 54-candidate bounded scoring preflight. It is diagnostic evidence only. No v16 full generation acceptance run was started, and this archive makes no release-acceptance claim.

The source is commit `9785a4b81c58323c7047289a2ee2e6879285375c` with outbound tree SHA256 `86c93a7c9b50782847a676773241a83fc1e392ea5d8160754c85cb41db828346`. Generator identity is `outbound-grounded-en-v16:9dbf9a0a730d68553679c594716c734d`; reviewer identity is `outbound-semantic-en-v9:8f91370c0b06ded2dc2bc989933db285`.

Both generation diagnostics contain nine complete operations with no generation failures. The scorer preflight preserved all 54 original candidate texts and complete operation bindings. All 54 grounding scores were 2. Note-mode relevance and voice each scored 24/27 (88.9%), below the 90% minimum; note-mode CTA scored 26/27. Existing-connection sequence relevance scored 26/27, while sequence voice and CTA scored 27/27. The first-round grades, adjudications, provider IDs, completed transport receipts, raw scorer outputs and logs remain unchanged in the archive. No grades were rerun, filtered, normalized, or replaced, and no rubric or threshold was changed.

Each archived source file is stored as deterministic gzip. `artifact-manifest.json` records the source path, raw byte count and SHA256, archive path, compressed byte count and SHA256. The archive inputs were scanned for credential-like bytes; `.env` and `.env.*` paths are excluded before opening.

All contexts and records are synthetic. No credentials or password-bearing database URLs are included.
