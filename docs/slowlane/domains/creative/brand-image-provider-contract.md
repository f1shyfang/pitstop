# Brand reference image provider contract

> Historical contract: the configured project runtime now uses [OpenAI](../../openai-creative-image-provider.md) and Cloudflare R2. This Replicate contract is retained for historical records and controlled compatibility tests; it is not an active provider option.

Status: the bounded image contract is composed through the [job-bound terminal runtime](generated-output-terminal-runtime.md). It remains unavailable without all explicit provider/storage/decoder/runner gates and has no live provider acceptance evidence.

## Pinned provider capability

Replicate's official immutable `black-forest-labs/flux-kontext-pro` version is pinned to `64734fe9bb527757ee720f64e35cf8266a8f48449f6ee7722fb2dec26a7a0476`. Its documented input uses `prompt`, `input_image`, `aspect_ratio`, and `seed`, and returns one output URI. The adapter maps the prompt and options through the existing configured-version path, and maps a materialized image only to `input.input_image`.

The capability is opt-in using `allowBrandReference: true` for the exact `replicate-brand-image` key, image operation, and pinned version. The environment factory registers that model only when `CREATIVE_REPLICATE_BRAND_REFERENCE_ENABLED=enabled`; no arbitrary model/version can enable media. Existing image and video configurations remain text-only. The adapter preserves authenticated provider success and the raw output count, while the runner rejects any prediction that does not have exactly one usable URI before PUT. Poll lookup has no model context in this adapter, so the runner applies the same one-output check before materializing a polled result.

## Transient reference DTO and bounds

The worker-only `ProviderReferenceImage` carries an `assetId`, the canonical positive decimal asset `version`, a JPEG/PNG/WebP `mime`, and a bounded base64 `dataUri`. The server materializer derives this DTO from persisted job state and authorized immutable bytes; provider input is not an API request schema. The provider revalidates the asset version, canonical base64, MIME agreement, and decoded size. Separately, the configured model key and version must match the pinned Replicate model before media can be submitted.

The transport limit is 750 KiB decoded, so the image data URI remains below Replicate's documented 1 MiB data-URI recommendation. Assets above this transport limit are unavailable on this initial path; the Brand upload limit is unchanged. Image bytes use a separate budget from the prompt and scalar options, whose existing textual limits remain enforced. The public `aspectRatio` option maps to `aspect_ratio`; when omitted, the model receives no aspect ratio and uses its `match_input_image` default. Colliding camelCase/snake_case aliases and unsupported public image options are rejected. `input_image` cannot be set through model options. No signed URL, data URI, or source media is persisted or logged by this contract.

Only JPEG, PNG, and WebP are allowed. GIF, video, and audio are unsupported. This contract does not enable provider requests by default, provide credentials, or establish live acceptance.

## Sources

- [Pinned Replicate model version schema](https://replicate.com/black-forest-labs/flux-kontext-pro/versions/64734fe9bb527757ee720f64e35cf8266a8f48449f6ee7722fb2dec26a7a0476/api)
- [Replicate prediction input files](https://replicate.com/docs/topics/predictions/input-files)
