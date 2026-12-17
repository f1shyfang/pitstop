# Recover a feedback draft on this device

Support drafts stay in the existing storage for one actor and workspace. Saving a draft sends no message. A temporary read failure offers a read-only retry. Before saving, opening or removing a draft, the editor checks the saved value against the last bytes it read. A change or an unreadable value stops the action. A storage event can also signal a newer copy.

Reloading preserves the current kind and text in the mounted editor. If someone changed the same draft, choose whether to apply the edit to the current version or save a new draft. A removed draft cannot be overwritten. Reset requires confirmation, checks the stored value again after the prompt and applies only to saved drafts. It keeps the current input as a new draft.

## Checks and limits

The [source and logs](evidence/w09-feedback-draft-conflicts) cover `4853771b509852f89a5086dfa0c15fa8e65ad9c9` on `88a694bc93e53f80f4f0066b4706395eddc62d42`. The initial external probes reproduced an overwritten newer draft and an unavailable read retry. The first mounted regression run had five failures. An earlier baseline run missed the added probes because it used the wrong directory. Review then found that resetting corrupt saved data could also clear unsaved text, and that Edit could open stale bytes before a storage event arrived. All three new regression cases failed before repair.

The final route generation, TypeScript, scoped Biome and 81 portable tests in five suites passed. Independent verification passed 79 checks, including 15 additional cases and repeated controls. The tests use simulated storage and controlled identities. The checks detect observed changes. Browser storage does not offer an atomic compare-and-set across simultaneous tabs. Recovery of unsaved input requires the same mounted generation. Focus refresh, sign-out and workspace changes can remount the editor. No links were followed, no messages were sent and no remote storage was added.
