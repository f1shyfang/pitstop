# Studio Brand image review

A member can save the AI image draft, check the current Brand details and inspect the original image in Studio before requesting a quote. An advertised model must explicitly support this input. Review and generation each require a separate action.

## Read, review and quote

The new workspace Brand reference read uses the same canonical Brand projection as generation. It returns the facts used by the model, the current version and content hash, and eligible image metadata. It omits storage locators, image bytes and signed preview links. Viewing the image uses the existing protected preview for its exact version.

The model accepts a single ready JPEG, PNG or WebP image up to 750 KiB. A set or an ordinary media selection cannot silently replace it. Missing, incomplete and unsupported projections leave generation unavailable. The client preserves a saved draft without claiming it can be generated.

A fresh quote rechecks the workspace, saved variant and annotation, Brand version, context and image before accepting the reviewed reference. A change to the applicable promotion during the read or quote requires another review. A replay first checks the authorized original receipt, so an unrelated later Brand edit cannot create a duplicate job. This does not authorize new use of stale material.

## Recovery

An unclear submission stays available for an explicit retry with the original body and key. Up to four pending commands can survive a refresh of the same signed-in view in page memory. A 15-minute limit applies on read. Leaving the identity or workspace scope invalidates recovery. Reloading the document can lose it.

After a verified approval, the submitted variant cannot receive a fresh quote. Polling can show a completed answer while a later read is pending. A newer valid answer takes precedence. An unconfirmed second approval cannot display the earlier output as its own result.

## Verification

- Initial read and quote tests reproduced four failures. Further checks reproduced promotion rollover between capture and validation. The focused repair passed the original tests with the corrected model and size contract.
- Independent review found missed retries after focus changes, quote expiry and a consumed variant, then three delayed-response failures. The final independent run passed 239 committed cases plus 36 earlier probes and nine additional checks. These counts overlap with the local suites.
- Route type generation, TypeScript and scoped Biome passed. The final local run passed **494 tests in 29 suites**. Earlier fixture and type errors are retained. The three cases for delayed reads and an uncertain submission also passed in a run of 104 tests.
- The PostgreSQL fixture used the actual parent and variant endpoints, protected upload, Brand read, quote and explicit approval handlers. Three cases passed on the 45-entry migration history. Exact replay after a Brand change produced one job. The submitted annotation matched the original snapshot. A second fresh quote for the submitted draft was rejected. A separate historical reservation fixture passed six cases. A missing database readiness variable originally caused a 503 in the extended fixture.
- [Source hashes](evidence/w05-studio-reviewed-brand-image/source-sha256.json) and [compressed test output](evidence/w05-studio-reviewed-brand-image/log-sha256.json) include the failing attempts and repaired runs.

Clerk, object storage, the small media fixture and probe, and the model boundary were controlled. The native tests compose the handlers using these substitutes. They do not verify the full default production assembly, live model output, browser playback, worker dispatch or commercial settlement. No new model, payment, training, sharing or provider activation is enabled.
