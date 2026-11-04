# Creative provider and media development readiness

Run the redacted local preflight from `apps/web`:

```sh
node scripts/creative-provider-readiness.mjs
```

It loads ignored `.env.local` before `.env`, while existing shell/Doppler values keep precedence. It prints only check names and presence, exits nonzero when required local configuration is absent, and makes no network calls. A green result is configuration presence only. It does not validate credentials, S3 permissions/versioning, the sandbox snapshot, worker composition, quota wiring, or provider output.

To check the existing Doppler development-personal config without copying values into files:

```sh
doppler run --project slowlane --config dev_personal -- node scripts/creative-provider-readiness.mjs
```

Enter any new development-only credentials in Doppler's secret editor. Keep them out of shell arguments, source control, evidence and chat. Do not copy production secrets into development. After setting credentials, rerun the same preflight; it will still not print values.

## Requirements for the pinned Brand image path

- A development Replicate token, plus `CREATIVE_REPLICATE_BRAND_REFERENCE_ENABLED=enabled` and `CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION=enabled`. The image adapter installs the pinned Flux Kontext version itself; `CREATIVE_REPLICATE_IMAGE_VERSION` is not used for this path. Keep the manual gate off until an approved operator procedure exists for reconciling ambiguous submissions. The existing adapter cannot safely retry an unknown submit.
- An isolated S3 bucket with physical object versioning, `CREATIVE_MEDIA_S3_BUCKET`, `AWS_REGION` (or `AWS_DEFAULT_REGION`), and a 32-character `CREATIVE_MEDIA_SESSION_SECRET`. Supply a bucket-scoped development AWS credential or a working development IAM role through the AWS SDK chain. The generated-output adapter needs exact physical `VersionId` receipts and deletes. R2 source media can be read, but R2 generated-output writes are explicitly unavailable.
- One decoder path: `CREATIVE_MEDIA_DECODER_PROVIDER=sandbox` with a valid `CREATIVE_MEDIA_DECODER_SNAPSHOT_ID` and runtime Vercel authorization (`VERCEL=1` or `VERCEL_OIDC_TOKEN`), or `bwrap` with `prlimit`, ImageMagick `identify`/`convert`, and `ffprobe`/`ffmpeg` at the adapter's configured paths. The sandbox snapshot must be reviewed and built from an approved SHA-256-pinned image. The provisioning script can create a snapshot, but it requires Vercel Sandbox access and a reviewed base image; do not substitute the production snapshot.

Even after those settings exist, confirm the actual development composition has its Creative runner and Billing/quota adapter before attempting an operation. The preflight cannot establish that. Use a dedicated development workspace and finite provider allowance for any live acceptance; a live model request can incur provider charges.

## Configuration-source audit (5 November 2026)

The checked Doppler `slowlane` configurations were `dev`, `dev_personal`, `stg`, and `prd`; only variable names and presence were inspected. `dev_personal` contained Clerk, database, OpenAI and dataset settings, with no Creative media or Replicate names. Staging had no provider/media configuration. Production had R2/session and sandbox decoder settings plus dataset AWS settings, but no Replicate token or `CREATIVE_MEDIA_S3_BUCKET`; those settings cannot satisfy development Brand generation and were not copied. The local development env files in the verification worktree were absent. The preflight was also run against `dev_personal`: all three gates were blocked; only the default `s3` selector was present. No provider credential values were retrieved.

The machine has `ffmpeg` and `ffprobe`, but lacks the default `/usr/bin` decoder tools needed for the local `bwrap` path. Its Docker availability alone does not provide the network-isolated adapter or a reviewed decoder image. No live provider, storage or decoder call was made.
