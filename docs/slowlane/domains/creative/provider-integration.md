# Creative provider integration

Status: Replicate prediction transport adapter implemented with deterministic transport tests. Live generation, provider configuration and output verification remain unavailable until credentials, approved immutable model versions, worker/storage/egress contracts and an isolated integration environment are supplied. No provider request or purchase was made during implementation.

## Implemented adapter

`apps/web/src/modules/creative/infrastructure/providers/` defines the `GenerationProvider` contract and a Replicate HTTP adapter. The adapter only advertises configured image/video model versions and requires `REPLICATE_API_TOKEN` plus at least one model setting:

| Environment variable                                   | Meaning                                                              |
| ------------------------------------------------------ | -------------------------------------------------------------------- |
| `REPLICATE_API_TOKEN`                                  | Server-only Replicate API token                                      |
| `CREATIVE_REPLICATE_IMAGE_VERSION`                     | Optional immutable 64-character version hash for the image operation |
| `CREATIVE_REPLICATE_VIDEO_VERSION`                     | Optional immutable 64-character version hash for the video operation |
| `CREATIVE_REPLICATE_IMAGE_OPTION_KEYS`                 | Optional comma-separated allowlist for image model input fields      |
| `CREATIVE_REPLICATE_VIDEO_OPTION_KEYS`                 | Optional comma-separated allowlist for video model input fields      |
| `CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION` | Must equal `enabled` to expose capability or submit                  |

The product-facing configured model keys are `replicate-image` and `replicate-video`. These names do not assert that a particular model was evaluated or approved. A configured version must be checked by the deployment owner against that model's actual input schema; the adapter maps the Creative prompt to `prompt` and allows only bounded scalar settings whose names are explicitly allowlisted. There are no bundled or default models. Missing credentials, version settings, or the manual-uncertainty gate produce no available capabilities. The adapter refuses a provider submit while that gate is off.

Replicate documents asynchronous prediction creation at `POST /v1/predictions` with `{version,input}`, retrieval by prediction ID, and cancellation by prediction ID. It documents `starting`, `processing`, `succeeded`, `failed`, and `canceled` statuses. The adapter maps these to the internal accepted/running/terminal states. Provider output strings are retained only as HTTPS artifact candidates, bounded to 20. `downloadArtifact(url)` sends the required bearer credential only to Replicate's documented `replicate.delivery` host/subdomains, rejects redirects, and reads a bounded byte count. The caller must still inspect/decode/scan and durably store those bytes before a creative result is ready. Output links may expire under Replicate's data-retention behavior, so the worker must materialize outputs promptly.

Sources: [Replicate HTTP API](https://replicate.com/docs/reference/http) and [Replicate data retention](https://replicate.com/docs/topics/predictions/data-retention).

## Submission uncertainty and retries

Replicate's documented create API does not specify a create idempotency key or a lookup by caller-supplied client reference. The adapter therefore does not claim either capability. It sends a single POST and never retries it. A network timeout, HTTP 408/429/5xx, or unreadable create response returns `unknown`; the caller must persist that uncertainty and must not automatically submit again. Once the provider job ID is known, the worker can retrieve/cancel by that ID. Without it, `get(clientReference)` returns `LOOKUP_BY_CLIENT_REFERENCE_UNSUPPORTED`; manual/provider-side reconciliation is required before disposition or a replacement job. This is an explicit integration limitation, not a completed automatic-recovery path.

Provider error bodies and transport exception messages are never returned to application callers. API requests use a fixed HTTPS origin, refuse redirects, have a bounded deadline and response-size limit, and do not accept a provider API URL from input. Artifact fetches are restricted to the documented output host and its subdomains.

The `CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION=enabled` setting is an operator signoff, not proof that this repository already has a complete operator console. Before enabling it in an environment, root must provide an authorized administrative reconciliation port/runbook that leaves jobs and reservations untouched while uncertain, inspects the Replicate account's prediction list by creation window/model/version/exact input, matches stored local `provider_client_ref` and submit-intent evidence to a unique provider ID, and audits/attaches that ID so polling can resume. Replicate does not store the client reference as a searchable field. If there is no unique match, keep the job and reservation unknown; do not capture, release, or resubmit based on absence or guesswork. Apply the same procedure to trainings through the training list/model/version/destination/input. Until this port/runbook exists and is approved, leave the gate off. Provider data is removed after an hour by default, so late or ambiguous cases may remain unresolved; that limit never permits a blind retry.

## Persona training adapter

`replicate-training-provider.ts` implements Replicate's separate training API: create at `POST /v1/models/{owner}/{model}/versions/{version}/trainings` with `{destination,input}`, poll `GET /v1/trainings/{training_id}`, and cancel with `POST /v1/trainings/{training_id}/cancel`. It maps starting/processing/succeeded/failed/canceled into durable-facing states and returns Replicate's output version identity and HTTPS weight candidates separately. A succeeded response is not, by itself, proof that a persona is ready; the application must verify the destination/version, fetch and validate the resulting artifacts, persist them, and apply the paid-stage settlement policy before marking ready.

Training capability is exposed only when the API token, immutable source model owner/name/version, existing destination owner/name, model-specific training-data field, and at least one exact allowed HTTPS storage origin are configured:

| Environment variable                                   | Meaning                                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `CREATIVE_REPLICATE_TRAINING_MODEL_OWNER`              | Replicate owner of the trainable source model                                       |
| `CREATIVE_REPLICATE_TRAINING_MODEL_NAME`               | Source model name                                                                   |
| `CREATIVE_REPLICATE_TRAINING_MODEL_VERSION`            | Immutable 64-character trainable model version                                      |
| `CREATIVE_REPLICATE_TRAINING_DESTINATION_OWNER`        | Owner of an existing destination model available to the API token                   |
| `CREATIVE_REPLICATE_TRAINING_DESTINATION_NAME`         | Existing destination model name                                                     |
| `CREATIVE_REPLICATE_TRAINING_DATA_FIELD`               | Train input field name declared by that model's `train()` schema                    |
| `CREATIVE_REPLICATE_TRAINING_OPTION_KEYS`              | Optional comma-separated allowlist of scalar model-specific training fields         |
| `CREATIVE_REPLICATE_TRAINING_INPUT_ORIGINS`            | Comma-separated exact HTTPS origins for provider-fetchable verified dataset objects |
| `CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION` | Shared explicit gate; must equal `enabled` to expose or submit training             |

The adapter accepts a dataset archive URL only from one of those exact origins. It does not create archives, manufacture captions/images, assemble a dataset, copy browser URLs, or assume that a user's uploads are consented or suitable for training. Those are still explicit prerequisites: an authorized/consented selection of verified workspace images; model-specific dataset construction and content/schema validation; private durable storage with short-lived provider-readable URLs on an allowlisted origin; and a cleanup/retention policy. No training inputs are present if those upstream storage/input contracts are absent. The configured destination must already exist and be owned by the Replicate account/organization, as required by Replicate. The training adapter's `downloadArtifact(url)` also uses the allowlisted Replicate output host and bounded, authenticated fetch; caller-side verification and durable storage remain required before persona readiness.

The adapter and worker must preserve the same no-blind-retry rule as predictions. Replicate documents training lookup by training ID, not caller client reference, and does not document create idempotency. A timeout, 408/429/5xx or unreadable create response remains unknown and cannot be automatically resubmitted; when no training ID was received, an operator must reconcile it before any replacement. Replicate training webhooks are not enabled by this adapter; the assigned worker can poll by ID. Training callback verification and final artifact/destination verification remain integration work. Allowed train fields require explicit per-model `CREATIVE_REPLICATE_TRAINING_OPTION_KEYS` configuration; the configured dataset field is set by the adapter from an exact allowlisted storage origin.

Sources: [Replicate HTTP API — create/get/cancel training](https://replicate.com/docs/reference/http) and [Replicate output/data retention](https://replicate.com/docs/topics/predictions/data-retention).

## Evidence and remaining gates

Deterministic tests cover prediction and training request shapes, fixed origin/auth, absent configuration, model/status mapping, HTTPS output candidates, cancellation, provider errors, timeouts, dataset-origin restrictions, and the no-retry/no-client-reference-lookup rule. These tests do not prove live credentials, model compatibility, provider availability, dataset suitability/consent, safe egress, output validity, durable storage, billing, or persona readiness. The real worker must persist the client reference before each single submission attempt and use reconciliation for unknown outcomes; worker integration and live execution are separate gates.
