# W05 | Keep AI video references from being silently omitted

The current AI video provider accepts a prompt and options. A quote could authorize and retain private image or set references even though the submission omitted them. The saved draft and reference choices must survive until the author decides whether to remove them.

## Behavior

Builder explains the limitation and blocks a new AI video quote while direct media or ordered sets are selected. After removing references the author still saves the revised draft. Server checks apply to resolved sources, including prepared quote issuance and new approval of a historical quote. A queued first submission with unsupported sources fails before provider submission or output reservation. Existing receipt replay and the readback of work that may already have reached a provider follow their original paths.

The condition applies to the `ai:video` transport. It does not activate a model, change the approved prompt-only policy, send private bytes, add a still-to-video adapter or expand the Brand image path. The catalog retains its original slug and availability rules.

## Verification

At `9ffb9c348d7724eca69d5d9048e6f207526d7877` against `f87f338b0b1a02446d60036028de850e8a7c93ba`, route generation and TypeScript passed. Scoped Biome passed with 20 warnings in the historical test fixture. All 127 portable tests in nine files passed. The six isolated PostgreSQL reservation tests passed using the existing early migration fixture and its synthetic policy. The new case uses controlled ready media metadata, actual workspace source resolution and an exact set. The historical quote setup deliberately enters after the pre-quote guard. Approval creates no new reservation or job.

The [evidence](evidence/w05-video-reference-eligibility) includes five failing service and dispatch checks and two failing supported-Builder checks before the fix. An initial native fixture compared Creative UUID workspace keys to Billing text keys without casting. The corrected comparison and a separate exact rerun passed. An independent archive initially omitted a required SQL fixture. The corrected run passed 89 tests and six additional member, scope, consent and recovery controls. Earlier independent coverage passed 62 tests and five probes. Counts overlap.

These checks use controlled media and provider boundaries. They do not establish real upload, decode, external generation, full catalog support or signed-in browser behavior. The isolated reservation fixture is separate from the current full migration history.
