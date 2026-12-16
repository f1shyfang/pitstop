# Save and review persona drafts

Studio separates creating or editing a profile from confirming its base image. The user chooses a verified upload or a workspace gallery image, checks the private preview and explicitly reviews that exact version. A later profile edit invalidates the prior review. Archiving requires confirmation and the saved profile version. Quoted, training and trained profiles are protected from draft mutations. This change leaves generated bases, training approval and training accounting gated.

An optional UUID creation key is scoped to the actor and workspace. A retry of the original, unchanged draft returns the saved record with a single creation audit. Changed, reviewed or archived drafts reject the old command. Paging uses the creation timestamp at PostgreSQL precision and ID. A failed refresh remembers which page to retry.

## Verification

On `d9794d669a466d728c2b02ad9d5fef010068d753` integrated locally with the reviewed Studio media work at `e0ab179c5143ca1d306608a2f1c19f50135b5e77`, 141 cases passed across 14 focused suites. All 17 mounted PostgreSQL cases passed on the isolated 38-migration fixture. They exercise concurrent replay, versioned review, profile change, archive, cross-workspace denial, invalid age and cursor handling, and the quoted-state mutation guard. The latter uses a negative state fixture. No training job or artifact is created. Route generation and TypeScript passed. Scoped Biome passed with 29 warnings and one informational diagnostic after sorting test imports.

The [evidence directory](evidence/w05-persona-draft-review) includes failures before repair and overlapping reruns. Component transport, external identity, storage and decoding are controlled. Private previews are tested through the client contract. No live storage, model, training, generation or production browser acceptance is claimed.

## Recovery and integration verification

The independent review found that a failed refresh could hide a confirmed edit or restore an archived entry. It also identified repeated and missing gallery previews. Seven failures reproduced before the fixes. All 26 focused cases and the 70-case pair passed after reconciliation.

The first integrated portable run at `de66943b` passed 149 of 151. Two generation-access tests exceeded their 15-second timeout. The 17 mounted PostgreSQL cases passed separately. The failed run remains here for comparison.

Three more failures reproduced when the latest complete list omitted an item. Refreshed membership now takes precedence over earlier edit or delete receipts while retaining a newer concurrent receipt. Both focused suites passed all 74 cases. Three further probes exposed stale review state, list order changes and dirty input supersession on out-of-order reads. The first repair left one retry failure among 36 tests. After fixing the same-version retry, all 36 passed.

Integrated source `3a4ae2edc5aba22c458dfc447fe918a982921285` against `385127361c587aaa63978bf06d43b196ce519dbb` passed Next route type generation, full TypeScript, scoped Biome (29 warnings and one informational diagnostic), 158 portable tests across 14 files, and all 17 mounted PostgreSQL 17 cases. Independent review passed ten probes on this source. Tests used controlled identity, media and storage boundaries. Live training, external delivery and whole-browser verification remain outside this evidence.

## Current main and repository pin verification

After incorporating #113 into `c9d49bb6474501401ebb41ed00396bd95d8b9286`, all nine Studio files matched the earlier review. Route type generation, full TypeScript, scoped Biome, 158 portable tests and 17 PostgreSQL tests passed. On the preceding base one local run hit the 15-second generation-access timeout. The unchanged rerun passed.

In [CI run 49826363115](https://github.com/f1shyfang/pitstop/actions/runs/49826363115), the fixture reading the entire tracked path list failed with `ENOBUFS`. Another 3,408 web tests passed, 804 were skipped and seven were marked todo. The same failure reproduced locally through the pinned package manager. Main had a 1,047,285-byte list. This branch needed 1,051,178 bytes for 9,393 paths, exceeding Node’s 1 MiB default. The 4 MiB bounded read in `d3f9e1a0` follows the existing terminal persistence fixture. The listing matched the full committed tree byte for byte. No paths are omitted. The content hashes, deadline of 22 seconds, dependency checks, tool identities and database opt-in are unchanged.

The initial local runs also record the absent package-manager context, a sparse checkout missing a hook and local dependency scans reaching the original time limit. These local setup failures remain in the evidence. The actor database suite requires separate authority and was not enabled. The rerun on a complete checkout with the committed LFS pointers passed all 13 authority guard tests. The preflight took 13,876 ms, including 960 ms for repository contents and 12,815 ms for dependencies. Six native actor cases remained excluded. Scoped Biome reported four existing warnings in that fixture.
