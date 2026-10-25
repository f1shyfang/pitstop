# Advertising integration requests

This file records shared-owner changes required for complete production integration. Advertising does not shadow or fork the Identity implementation.

## Shared audit registration

Advertising now registers the following bounded action names at server module initialization and calls Identity's `appendAudit` in the same supplied transaction for the reachable draft mutations. The latest Identity registration API is in source commit `2fe6c95`; it must be included by root when integrating this branch. Remaining action registrations are reserved for the pending durable review/operation/connection endpoints.

- `advertising.campaign.created`
- `advertising.campaign.updated`
- `advertising.adset.created`
- `advertising.ad.created`
- `advertising.review.created`
- `advertising.operation.enqueued`
- `advertising.activation.reviewed`
- `advertising.activation.confirmed`
- `advertising.connection.updated`
- `advertising.account.selected`

Campaign and child draft mutations now use the shared audit stream; Advertising's local append-only table remains reserved for provider-operation evidence. It does not substitute for shared user-action audit.

## Request body limit

The approved Advertising specification allows 256 KiB. Identity's shared `readJson` currently enforces 16 KiB. Routes intentionally use the stricter shared 16 KiB limit. This safely narrows current drafts but limits targeting/placement payloads; a future shared validation change may raise the limit only if it preserves the global request-size policy.

## Settings integration transport

The permitted Settings change is exactly the import and the `Integrations` `ad-account` branch replacement in `settings-entry.patch`. The GitHub connector's automatic review rejected uploading the complete `settings.tsx` blob because it also contains unrelated UI and a personal email. No retry with the complete file was made. Root can apply the two-hunk patch to its owned settings integration; until then the Advertising component/API are implemented but the UI entry remains unintegrated on the remote branch.
