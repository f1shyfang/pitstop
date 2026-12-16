# Competitor editing from Radar and Brand

The competitor panel waits for workspace selection before loading its list. It distinguishes startup, authentication, no workspace, and failed reads. Owners can retry a failed read without creating a row in a list that only appears empty. Preference changes within the same scope preserve the form and the original retry. A changed actor, workspace, role or generation retires them.

## Confirmed and uncertain results

When a save or removal succeeds, Radar refreshes its count and selectable competitors immediately. It no longer waits for the editor's own list read. A stalled or failed response from that read cannot keep a removed target selected. A newer read supersedes an older one. A notice from a retired editor cannot appear in another workspace.

The inner editor and the outer drawer guard pending commands. After a lost reply, retry keeps the original request key, target, version and payload. An explicit stop abandons the local retry and refreshes both views. It cannot undo a completed write. A full reload still loses the in-memory retry.

## Evidence and limits

Against `47bf8c09908985ba26cf25ed9ef1e8d850a0c19e`, source `d6e0f3deeb702363df72a3013cf5f7861249e02c` changes four files. [The archive](evidence/w03-radar-competitor-workspace) binds 29 raw and compressed logs and the four source hashes.

- Five startup and scope failures and one read failure reproduced. An intermediate test incorrectly included the Identity bootstrap write when counting competitor commands. The corrected case checks one bootstrap request and the two competitor reads separately.
- Independent review found a regression when both dialogs closed after removal and a pre-existing lost-create retry problem. Six controlled cases reproduced the dismissal issues. Two further failures covered an interrupted current read and a held read superseded by a newer response. A separate three-case selection passed even though its original log filename ends in “red”.
- Route type generation, TypeScript and scoped Biome passed. The final local run passed 270 tests across 11 suites. Independent review passed 95 checks and five additional committed removal cases. The totals overlap.

These tests mount the real workspace provider, API hook, dialogs and Radar with controlled identity and network responses. They do not demonstrate live research, browser sign-in, provider licensing, database capacity, or a complete W03 workflow. No server permissions changed.
