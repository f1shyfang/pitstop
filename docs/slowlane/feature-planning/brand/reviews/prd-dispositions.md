# PRD findings and dispositions

Round 1 reviewer `/root/prd_reviewer`; actual report [prd-round-1](prd-round-1.md). Two findings, both confirmed; none rejected.

| Finding | Verification | Disposition |
| --- | --- | --- |
| PRD-1 competitor mutation permission | Recovery Intelligence `application/commands.ts:32` checks owner; update/archive handlers also use owner context. Shared role types do not override domain policy. | K9/K11 and permissions now explicitly member-read/owner-write for competitor references. Coverage records producer-owned CRUD. |
| PRD-2 rename and pronunciation | Brand `patchProfile` preserves confirmation on changed Name; `pronunciationFingerprint` contains text/audio only. Current code presence is not acceptance. | K4 now requires changed/cleared Name to invalidate confirmation, retaining text/audio; applies to manual, extraction and future Brand Kit updates. Spec/plan must address this actual delta and native race/rename tests. |

Round 1 source PRD `5d4af912d0cac9126dce2f6cd69aa48d4b3f30ea`, SHA-256 `fe34f68149c0e025992d7f9dbc6bbdf9254dc2146cf764f53c73c93f5c673dd8`. Round 2 must review entire revised PRD plus supporting coverage/evidence, not just these edits.
