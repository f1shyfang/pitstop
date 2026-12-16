# Writing language for new Studio drafts and saved revisions

This covers the Creative consumer of Settings-S02 for ordinary Studio drafts. It contributes to W05 and W09. The local integration at `9d7e38a90fc93c91fbefa31a5781463139ab0ad0` includes the saved-input editor at `7cbb8a2b740a25af48248a9e85aee219d8eab75d`. The [source hashes](evidence/w09-studio-writing-language/source-sha256.json) identify the fourteen files in the language change.

## Behavior

The builder reads the active workspace preference. English, Spanish, French and German map to `en`, `es`, `fr` and `de`. With no stored preference the server uses English and records the implicit default at version one. A stored preference can also start at version one. The write checks both the language and version under the workspace lock. An unsupported default requires a supported explicit choice. A failed read offers retry. After a conflict, users review the current default or select an override. Edits while saving cannot make the rejected version usable again.

The server records the resolved language, its source and a nullable preference version with the immutable draft input. The source is `default`, `workspace` or `override`. Explicit requests, including old option-only requests, are overrides. A server-assigned variant ID ties the stored receipt to its row. The hash covers the language and its provenance independently of that ID. Reads separate this receipt from editable input. No migration or historical rewrite is required.

A child copy preserves the saved choice as an explicit language, including a scriptless parent whose workspace has since changed. Resumed option and script choices stay aligned. Conflicting older fields require a decision. With neither saved language nor script, an ordinary legacy copy can inherit the current workspace preference or use an override. A definite unsupported-default rejection keeps edited inputs and requires a selection. Unknown write outcomes still require reconciliation. A separate script revision prefers the attached script language, then recorded or option language, with the prior English fallback when no source exists.

## Verification

- The initial tests reproduced missing inheritance and provenance. Independent probes then reproduced stale-version resubmission after an edit, misleading confirmation while an override was selected, contradictory script and option values, and lost language on scriptless copies. The committed [run hashes](evidence/w09-studio-writing-language/log-sha256.json) include earlier failures and partial attempts. The first run named `child-legacy-green` failed because a controlled Studio mock omitted the typed API error. The corrected two-suite run passed 89 cases.
- The integrated branch passed route type generation, TypeScript, scoped Biome with warnings, and 252 portable tests across 17 files. Independent review passed 49 checks with controlled UI and transaction dependencies.
- The dedicated PostgreSQL 17 fixture used the 44-entry canonical migration history and actual Identity, preference and Creative handlers. All 19 cases passed at `4fc3efd97a929fe368488af9e1d42e1e66385c35` before the last client-only legacy recovery change. The language case checks current and removed members, foreign access, first stored preferences, stale version, invalid combinations, a later unsupported preference and an explicit copy of an earlier Spanish parent. Six variants and four scripts persist. Prior rows stay unchanged and no quotes, generation jobs or pilot reservations appear.

## Limits

Clerk, storage and provider substitutes remain controlled. No live generation, translation quality, browser session or cross-device preference propagation is claimed. Custom and AI image do not inherit a writing option. No extra language option is added to a format that lacks it. A supported saved language does not enable generation, commercial operations, training or new sharing. Other settings, Relay and the wider catalog require their own evidence.
