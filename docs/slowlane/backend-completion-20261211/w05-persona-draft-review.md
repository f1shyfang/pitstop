# Save and review persona drafts

Studio separates creating or editing a profile from confirming its base image. The user chooses a verified upload or a workspace gallery image, checks the private preview and explicitly reviews that exact version. A later profile edit invalidates the prior review. Archiving requires confirmation and the saved profile version. Quoted, training and trained profiles are protected from draft mutations. This change leaves generated bases, training approval and training accounting gated.

An optional UUID creation key is scoped to the actor and workspace. A retry of the original, unchanged draft returns the saved record with a single creation audit. Changed, reviewed or archived drafts reject the old command. Paging uses the creation timestamp at PostgreSQL precision and ID. A failed refresh remembers which page to retry.

## Verification

On `d9794d669a466d728c2b02ad9d5fef010068d753` integrated locally with the reviewed Studio media work at `e0ab179c5143ca1d306608a2f1c19f50135b5e77`, 141 cases passed across 14 focused suites. All 17 mounted PostgreSQL cases passed on the isolated 38-migration fixture. They exercise concurrent replay, versioned review, profile change, archive, cross-workspace denial, invalid age and cursor handling, and the quoted-state mutation guard. The latter uses a negative state fixture. No training job or artifact is created. Route generation and TypeScript passed. Scoped Biome passed with 29 warnings and one informational diagnostic after sorting test imports.

The [evidence directory](evidence/w05-persona-draft-review) includes failures before repair and overlapping reruns. Component transport, external identity, storage and decoding are controlled. Private previews are tested through the client contract. No live storage, model, training, generation or production browser acceptance is claimed.
