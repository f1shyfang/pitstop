# Radar manual evidence

Radar now lists manual customer observations from the workspace’s 100 most recent evidence records. Members can read. Owners can invoke the existing, versioned redaction command after confirmation. Redaction distinguishes local removal from pending downstream updates.

Create and correction require explicit readiness from the authenticated privacy capability as well as current ownership. The default runtime reports privacy unavailable, so live customer authoring remains gated. Missing or failed capability reads preserve existing evidence access and the independent redaction action. Existing erasure keys, suppression checks and request receipts still govern the underlying commands.

Sixteen focused tests passed, covering Radar mount, exact retry, current-head correction, role/scope changes, confirmation, local redaction, stale reads and unavailable privacy. Route types and TypeScript passed. The component tests use controlled transport and establish no live ingest, provider, backup/restore, or end-to-end downstream acknowledgment proof.
