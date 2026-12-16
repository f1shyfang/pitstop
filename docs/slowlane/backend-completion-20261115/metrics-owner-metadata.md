# Metrics owner and account metadata

Metrics uses the genuine current owner and caller AppTx to resolve private
Publishing or Advertising credentials. Member Analytics checks use metadata-only
bindings and actual Identity ownership; they do not decrypt credentials or invent
an owner actor. A rotated credential, transferred owner, changed account revision
or obsolete configuration prevents current facts from appearing verified.

YouTube requires both returned read and Analytics scopes. Meta requires the
reviewed v26 protocol plus a fresh, Advertising-owned metadata receipt from the
explicit owner POST endpoint. That endpoint makes a bounded account GET, records
the exact target, status, currency and reporting zone, and advances the account
revision atomically. It preserves Advertising capability state and consumes no
publishing allowance. Incomplete or unknown responses create no evidence;
known authorization rejection produces unavailable evidence that fences the
older configuration. There is no guessed timezone or client-supplied account
metadata authority.

The receipt is immutable and bound to actual account/connection revisions,
credential metadata, connection subject, current owner and its audit. Database
admission and deferred completion guards enforce that transaction; UPDATE,
DELETE and TRUNCATE remain rejected. Request deadlines cover database lock
waits, commit acknowledgment and bounded HTTP/body reads.

After the temporary-runtime loss, an independent reviewer reran the 33 native
cases against a new allocation using the actual registered22 chain plus the
explicit candidate metadata table. All33 passed without skips. This includes
genuine Meta OAuth selection through the mounted metadata endpoint and the
Billing enrollment clock regression. Source review, additional independent
probes passed separately. Canonical23 fresh/upgrade/catalog/history/no-op checks
and20 Performance native tests also passed; see `metrics23-schema-unit.md`.
No whole Metrics or backend acceptance is claimed here.
