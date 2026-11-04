# Automatic contextual Relay retrieval

Predicate: a normal main-chat question without a library toggle retrieves the relevant committed X post; a follow-up draft resolves the previous result, reuses its current permitted source revisions and cites the original post; both turns survive reload with no new model calls. The corpus remains 233 indexed records.

Relay uses its configured low-cost answer model to choose retrieval or a general response from bounded recent conversation. General responses are returned from that same call, rather than invoking another model. The planner receives user/general-chat text and a library-response marker, never unchecked prior source excerpts or library-derived answers. A missing or disabled library retains ordinary chat behavior.

For retrieval, the planner rewrites a standalone query and distinguishes research from drafting and source reuse from a new lookup. Author and handle text participate in keyword search. Exact matches avoid a query embedding; otherwise the existing hybrid retrieval is used. A new lookup costs at most three model attempts including routing. A source-reusing follow-up costs at most two. Every provider attempt is reserved against the existing persisted workspace allowance; no automatic retries, extraction or re-indexing are added.

Before a follow-up uses prior answer or draft text, its source revisions are reauthorized and rehydrated. The answer service pins those exact references and checks eligibility/revision again before dispatch and publication. Revoked or stale prior sources fail closed. New-topic retrieval does not copy the previous answer into its prompt. Saved responses preserve references and omit copied source bodies; history reads still reauthorize.

Drafts are labelled as original drafts inspired by the cited posts. Model instructions permit creative wording, require citations, and prohibit turning a source author's claims or experiences into facts about the user or their brand. General replies do not claim to have retrieved evidence.

Implementation verification: 47 focused chat/orchestration/history/UI tests, 43 dataset infrastructure tests, web TypeScript and targeted lint pass. Tests include real UI transport across an automatic answer and draft follow-up, reload without regeneration, schema-validated routing, general responses without a second model, keyword-versus-semantic spending, pinned-revision reuse, stale references, outsiders and source revocation. Real PostgreSQL semantics are exercised through PGlite. Signed-in production evidence follows release.
