# Main Relay post library

The main Relay composer can select Post library and submit a question in the same saved conversation. Explicit natural-language requests to search posts or the post library also use retrieval. The server selects only a corpus among the signed-in user's enabled dataset memberships; no client-supplied dataset workspace grants access.

The existing 233-post index and bounded DatasetService answer pipeline are reused. Hybrid retrieval plus grounded synthesis use at most two paid attempts per question, the persisted 25-call ceiling applies, and there is no extra model planner or automatic retry. No ingestion, classification or indexing is repeated.

Answers are custom message parts with server-generated citation references. Saved history retains the grounded answer and post/revision references, but omits copied source author/body. On every history read, current membership, current revisions and generation eligibility are checked and source excerpts are rehydrated. If any cited source or membership is unavailable, the whole answer is redacted. Library-derived answers are excluded from general-model context, preserving those source permissions. Each library question independently retrieves current sources.

Client-submitted/imported chat messages remain text-only, so clients cannot forge library answer parts. History list previews do not extract library-derived content. Normal chat keeps its existing server transcript and concurrency controls. The library is personal to the authenticated dataset member, independent of the marketing workspace label shown by legacy chat.

Verification at implementation checkpoint: 36 chat/history/UI tests and 41 dataset infrastructure tests pass; web TypeScript and targeted lint pass. New cases cover citations within separate messages, safe source text rendering, no planner/general-model call on the library path, content omission from stored excerpts and general context, oversized input, source-access changes, stale revisions, suspended posts and outsiders. Signed-in production verification follows release.
