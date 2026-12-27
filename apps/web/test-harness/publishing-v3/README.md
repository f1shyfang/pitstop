# Controlled Instagram worker checks

These tests exercise the publishing worker behind the internal job route.
They simulate sign-in, storage and provider HTTP. No Meta account, external
credentials or rollout is needed. The tests invoke each worker tick directly.
A real scheduler, live publishing and user demand for automation remain
unverified in [epic #15](https://github.com/f1shyfang/pitstop/issues/15).

## Local run

Use the repository's pinned Node and pnpm with a frozen install. On Linux
provide `flock`, Bubblewrap, `prlimit`, FFmpeg with libx264 and FFprobe. Use
a disposable loopback PostgreSQL database named `test_*` with pgvector and
pgcrypto installed. Set `PILOT_CREATIVE_TEST_DATABASE_URL` and
`NATIVE_TEST_DATABASE_ALLOCATION_MANIFEST` for that database. The manifest
must match the [native allocation checks](../../src/test/native-database-allocation.ts).
The fixture checks the registered Instagram migration's position and checksum,
then migrates the complete current chain in a fresh schema per test.

From `apps/web`, use a shared absolute mutex path for the allocation. The
following command generates an ephemeral internal job token for this process.

```sh
NATIVE_TEST_MUTEX_PATH="/tmp/pitstop-instagram-native.lock" \
INSTAGRAM_NATIVE_EVIDENCE_DIR="$(mktemp -d)" \
INTERNAL_JOB_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")" \
node scripts/run-instagram-v3-native.mjs full-read unknown-and-cancel
```

Allow several minutes for serial execution. Three cases wait for real
one-minute worker intervals. The local PostgreSQL 17 run used JIT off in the
disposable database and a single CPU with a 2 MiB stack for the test process
to keep FFmpeg under the existing sandbox limit.

## What to check

- `full-read.native.ts` follows approval through review, scheduling, private
  media delivery, a public receipt and accounting. A subsequent worker tick
  must leave one container creation and one publication.
- `unknown-and-cancel.native.ts` loses each provider response in turn.
  Recovery preserves the original hold and avoids resending content. A
  revoked workspace grant or cancellation before dispatch prevents submission
  even when the worker runs again after the due time.
