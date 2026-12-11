# Operational checkpoint failure

The exact raw artifacts preserve the bd1abd93 run interrupted by local ENOSPC. The checkpoint contains20 generation operations; the isolated database retains21 successful generation jobs and30 context reviews. No validation ran. The extra durable results and all native job/attempt/candidate evidence are retained separately. The artifact could not write an incomplete marker and must never count as acceptance. Agent factual inspection covers only operations0–19.

The evaluator now writes a private exclusive sibling file and replaces the prior checkpoint only after a complete write. ENOSPC from write or rename permits at most61 filesystem attempts with60 five-second waits. This retries identical serialized bytes; it cannot redispatch model or Billing work. Other errors fail immediately. Regression tests exercise actual partial temp files, bounded exhaustion, exact-byte retention, rename errors, EEXIST ownership and private permissions.

The external disk-space controller creates four task-owned64MiB spare files, releases them under pressure and cleans them on child exit. Its offline tests make no provider calls. These helpers and logs are preserved byte-for-byte for auditing.
