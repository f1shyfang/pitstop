# Publishing connection contracts and staged proof schema

Review unit only. Proposed allocator slot0026 is held for this work; the SQL lives
under Publishing `infrastructure/staging/` and is not a canonical migration. No
journal/snapshot, existing schema module, repository, or existing SQL function
source was edited for this unit. PR109's reserved0024/25 remain intact.

The authoritative allowance remains existing Billing pilot
`publishing.connections`, limit5, with used plus held counted together. The unit
adds producer evidence, not a second quota, paid plan, supplier or Provisioning
producer. Full Publishing post quota/worker integration is separate work.

## Concrete boundaries

Billing `application/pilot-publishing-connection-contract.ts` defines the closed
owner and original-terminal scopes, transaction-bound prepared/verified handles,
original allocation tuple, and fixed inventory paging/recovery protocol. Runtime
implementation must verify live handle identity in a private registry, exact
AppTx/current actor/session, and scope lifetime; TypeScript brands alone are not
authorization. There is no executable default-success factory in this unit.

Publishing `application/pilot-connection-contract.ts` defines strict new-connect,
targeted reconnect, selection and disconnect commands with decimal string numeric
CAS values. Clients cannot provide a meter, allowance, producer, payment fact or
provider completion receipt. The provider owner receives only a server-minted
acknowledged claim and returns an opaque in-process known outcome. The claim pins
original owner/session/provider, flow revision, exchange fence and lease, and
grant/allocation/generation/reservation. Actual current owner/session checks are
required again before positive credential attachment. Lost/unknown exchange
outcomes never authorize a new provider call or release.

The staging SQL adds monotonic account/flow revisions; immutable original flow
and session binding; encrypted original start response for stable replay; one
exchange fence and known-discovery hash; and immutable, minimal producer results.
Result rows pin exact offered subject/candidate vault reference, final account
vault reference/revision, original backing, actual audit ID and effect ID. The
discovery/result hashes are server evidence fingerprints, not vendor usage or
payment receipts. Real implementation may mint them only from the actual adapter
outcome and persisted producer state.

Closed capacity effects cover held→used attach/restore, held→released definite
failure, used→released disconnect and repeated used→used refresh. Refresh remains
on the same canonical account/allocation/generation. Temporary candidate vault
access must be revoked before a final producer result commits. Numeric account
CAS prevents a reconnect result from overwriting a changed account. An unknown
exchange cannot become a user-denial release. Original terminal cleanup may
close unsent work after owner/grant revocation without authorizing attachment;
refresh-failed cleanup may preserve the current account without a quota effect.

Independent staged review found two rejected assumptions: a failure result could
use an unrelated allowed reason, and live `exchanging` cleanup could omit a known
outcome. Both native probes were reproduced separately before the fix. SQL now
enforces one complete kind/reason/source-phase/evidence matrix in its row CHECK;
the internal result DTO enforces the same closed combinations. Started or unknown
exchange cleanup requires its original exchange fence and the exact bound known
discovery-outcome hash, together with the existing immutable flow/result and
cleared candidate credential checks. Lease expiry alone supplies no outcome.
Unclaimed pending cleanup keeps a null fence/hash and remains valid after the
original owner/grant loses authority. A parsed DTO or arbitrary hash is not an
adapter receipt or authority to submit a completion.

Existing SQL guard function bodies remain intact. Conditional triggers route only
Publishing rows to new validators; existing domains retain their prior validators.
The draft expands closed CHECK cases and replaces only the uniqueness rule needed
for repeated refresh. Existing permanent once-only effects/request bindings remain.

## Inventory and acceptance still required next

The source/recovery contract specifies keyset pages of200 with a total ceiling
10000, canonical account/flow identity, complete-flow deduplication, retained
unknown holds, explicit unresolved reasons and lower bounds. It does not claim an
implemented collector. Existing unavailable grants retain null totals. Only an
explicit current-owner recovery may produce a verified successor inventory;
neither migration, read, grant replay nor connection start may reset them to zero.

After independent review, implementation must supply the executable Billing scope,
source collector/recovery, encrypted start replay, genuine current owner/session
and provider/vault outcome binding, route/client integration, and bounded original
terminal cleanup. Canonical allocator/metadata integration follows the released
schema lease. Actual fifth/sixth concurrency, complete route-to-data lifecycle,
configuration-outage replay, reconnect/restore and browser/provider acceptance are
remaining work. They are not established by schema-only tests.

## Bounded evidence

The native staging suite uses the actual canonical18 migrations and an explicitly
allocated local database, verifies catalog identity through the shared fixture,
applies the candidate only in its random owned schema, and drops that schema.
It tests controlled persisted producer/backing/audit/vault facts; those synthetic
facts are not real OAuth, current Clerk session or admission/remaining proof.

Native checks cover exact immutable attach, session/subject/vault/audit/generation
tamper rejection with rollback, numeric account CAS, revoked-grant exchange denial,
original-session immutability, held→released failure, repeated same-generation
refresh, original unsent cleanup after owner/grant revocation, and rejection of
user-denial release after an unknown exchange. The actual default route red remains
separately reproducible and no production binding is claimed fixed by this unit.

Correction verification: 18 native cases and 12 DTO cases pass with zero skips,
including all 1,200 kind/reason/phase/evidence combinations and separate live,
expired-started and unknown cleanup cases. The reviewer's two unchanged probes
also pass against the fixed SQL; the other 18 cases are deliberately filtered in
that probe-only run. Independent closure review remains required before any
runtime/canonical activation.
