# All 233 persistent corpus and Relay

Goal: all 233 committed complete X records become a durable workspace-scoped searchable corpus, indexed without repeat extraction/classification, reachable from Relay UI.

Rigor: high at import authority, idempotency, source disclosure and embedding publication; bounded model spending. No multi-hour blind run: progress and concrete artifacts remain visible. User explicitly requests corpus use; imported approved state records admission for this purpose, while original needs_review remains provenance and author claims remain unverified.

Predicate: persisted counts 233 posts and 233 current-model embeddings; rerun produces 0 new posts and 0 provider embedding calls; workspace outsiders/source revocations remain excluded; main Relay UI opens library, searches corpus, asks a grounded question and displays exact citations after reload. Real-provider indexing is bounded to four batches of at most 64 posts. Query synthesis remains one query embedding plus one answer call, no planner.

- [x] Ground current schemas, permissions, committed input and UI.
- [x] Compare importer/source and agent integration alternatives through independent read-only design runners.
- [x] Add production parser, immutable source import and repeat-safe admission tests.
- [x] Add bounded embedMany and resumable current-hash indexing tests.
- [x] Import/index all 233 in a persistent authorized workspace; verify rerun and exclusion.
- [x] Add authenticated corpus counts and main-agent Post library entry point.
- [x] Verify the full corpus and agent UI in the signed-in production browser, including source access and reload; earlier synthetic checks covered responsive layout.
- [x] Record measured calls, result paths, limits and deployment state.

Synthesis: use existing dataset tables and DatasetService scopes; no parallel vector store. Imported source is JSONL with derivation metadata, not a fabricated recording. Store old frame references only in immutable source artifact; they are not storage authorization. Use deterministic IDs and reject tombstone/revision conflicts. Batches reserve before the one provider attempt; persistence rechecks current eligibility and exact revisions. Keep library answers out of generic saved chat to avoid copying revocable source text into an unrelated persistence system. Main agent provides an explicit library mode entry.

Environment grounding: local DATABASE_URL points at a database with no dataset tables; do not apply schema there to disguise a production check. The existing production Neon branch is named in the prior handoff. MCP auth failed, but the existing Neon CLI session authenticated successfully. A direct connection was captured in a temporary 0600 env file without displaying secrets. The authorized production import and indexing subsequently completed; see all-233-verification.md.
