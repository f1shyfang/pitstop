# Brand integration checkpoint — upstream dependency

Status: implementation/review in progress; no final completion claim.

Update: Identity checkpoint `2fe6c95ffe351c1887596164065e8cf0a925d120` now initializes the service capability symbol and supplies the action registry. The source-level blocker below is historical and resolved in that checkpoint. Brand is testing the real bindings and wiring same-transaction audit registration/writes against this updated reference. Identity's own independent re-review and final native integration remain separate gates; neither is claimed passed here.

## Identity capability fix status

Identity reference dependency was advanced to `2fe6c95` and now initializes a real module-private `capabilityTag` symbol; `requireServiceCapability` also validates the purpose marker. The previous erased-symbol blocker observed at e835c14 is resolved in the current reference files. Identity owns these files and they are excluded from Brand changes. This records source inspection only; it does not claim the full Identity suite or native combined runner passed.

Brand's real production runner calls the shared capability and service workspace mutation APIs. Bound route coverage verifies configured token acceptance, bad-token rejection and purpose-scope rejection using the actual shared service helper. The job transaction path still requires native multi-connection integration evidence.

## Test evidence reported by root

Root reported earlier native integration evidence against a previous Identity/Brand/Creative snapshot. It does not validate the current 2fe6c95 audit contract or final Brand changes and is not promoted here as current evidence. Coordinator native verification remains required.

## Local integration method

Identity runtime reference dependency files are materialized locally only for Brand compilation and testing. They remain Identity-owned and are excluded from Brand commits. Only Brand-owned source/API/docs and explicitly granted Brand UI regions are persisted on this branch. Native cloud PostgreSQL remains unavailable due the verified UID sandbox constraint; local evidence uses PGlite and deterministic transport/browser adapters with explicit scope.

