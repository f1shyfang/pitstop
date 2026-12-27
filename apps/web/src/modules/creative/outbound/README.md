# LinkedIn outbound local rehearsal

This module is isolated from production. The integration suite is the only
composition root. It renders `OutboundStudio` in jsdom and calls the service
against disposable native PostgreSQL. A synthetic reviewer and generator use
fictional details. The test catalog prices one generation at two fixture
credits to exercise the current Billing ledger. This is not a price proposal.

## Guarded local CI

Use a dedicated, disposable PostgreSQL instance bound to loopback with
pgvector and pgcrypto available. The database role needs permission to create
databases and install the extensions required by the current migration chain.
Use a disposable local role with those privileges only on this test server.
Allocate the empty control database `test_outbound_pilot` once, outside the
repository. For example, with the local role in `PGUSER`, the explicit local
port in `PGPORT` and credentials held outside the checkout, run this once.

```sh
createdb --host=127.0.0.1 --port="${PGPORT:?Set local port}" \
  --username="${PGUSER:?Set local user}" test_outbound_pilot
```

Keep the connection string in a private shell environment outside the checkout.
Its form is `postgresql://USER:PASSWORD@127.0.0.1:PORT/test_outbound_pilot`.
Do not use a forwarded connection, hosted server, shared app database or
production credential.

From the root with the pinned dependencies installed, run the following in
a shell with `OUTBOUND_TEST_DATABASE_URL` exported.

```sh
(
  set -eu
  : "${OUTBOUND_TEST_DATABASE_URL:?Set the isolated control database URL}"
  export CI=true OUTBOUND_TEST_DATABASE_URL
  pnpm --filter web exec next typegen
  pnpm --filter web exec tsc --noEmit --incremental false
  pnpm --filter web exec vitest run --maxWorkers=1 --no-passWithNoTests \
    src/modules/creative/outbound/
)
```

Without the variable Vitest skips the native suite. The explicit shell check
prevents a skipped rehearsal from counting as a local pass. The suite rejects
other hosts, missing ports, URL options and other control database names. It
creates a unique `test_outbound_<uuid>` database from `template0`, runs the
repository migrations there and drops only that database on teardown. The
control database is left intact. A killed process can leave an orphan test
database. Confirm its identity and ownership on the disposable server before
cleanup.

## Studio path

Use **Saved drafts** after a reload. Reopening a draft rechecks membership,
loads persisted text and checks, then shows the requesting actor's active
generation first. **Check progress** reads state without reissuing the job.
No prospect details, quotes or pending operations are stored in browser
storage. Unsaved text and unconfirmed proposals are outside this resume path.

A full set and a single alternative have different quote and receipt inputs,
even for a connection request. A selective follow-up uses the ordered earlier
messages. Generated candidates retain a reference to the confirmed context
used to produce them. A new alternative preserves selection and acceptance
until explicitly chosen. Starting the other mode creates a separate draft.

**Revise context** saves fresh brief and prospect revisions. The selected
context changes only on adoption, which invalidates previous acceptance and
validation eligibility without replacing selected text. A late contradiction
also blocks generation, acceptance and export against the disputed context.
Resolve every conflict and review the new context. The old assertions and
explicit resolution remain in the prospect's history until deletion.

## Boundaries and recovery

- The host supplies a trusted actor. Every Studio action rechecks workspace
  membership under the workspace lock. Members collaborate on drafts.
  Generation status and cancellation are scoped to the requester. Only the
  workspace owner can delete a prospect. This removes its dependent drafts,
  reviews and messages while retaining the separate brief, opaque receipts,
  usage, job history and accounting records.
- Quote acceptance reserves credits in the same transaction as queuing the
  job. Reuse the same submission key on an ambiguous response. Never create
  another key to recover a job. The worker verifies the membership row,
  dependency fingerprint, draft version and lease before publishing.
  Publication and capture commit together. Cancellation, rejection and
  obsolescence release the reservation.
- A local operator can invoke the worker again with the same job ID after a
  crash. A running job waits until its persisted lease expires, then the next
  invocation fences the attempt and releases the hold. There is no scheduled
  reaper. A failure during settlement rolls back the entire completion. Check
  job status first and use the same expiry recovery if still running. Never
  reissue generation for a running job. A missing or inconsistent ledger
  operation, an unresolved settlement or a repeated release error needs
  operator reconciliation against the job, obligation and ledger evidence.
  Do not force a terminal state or overwrite ledger history.
- Synchronous review is local and bounded by the workspace admission policy.
  The asynchronous generator is attempted once. Neither fixture can establish
  grounding quality or provider-side settlement behavior.

No route, signed-in Studio mount, shared worker scheduler, live provider,
production price, network review, LinkedIn connection, scraping or sending
is enabled. Production wiring, external delivery reconciliation, real-browser
accessibility and responsive checks, durable network validation retries and
the independent live evaluation remain open. Both Social modes stay off. See the
[recovery checklist](../../../../../../docs/linkedin-outbound-recovery.md).
