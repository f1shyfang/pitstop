# Focused external repair, pending independent closure

Original sibling `instagram-credential-v1` and reviewer RED probes remain unchanged. Current fixed-sibling source is not the copied original receipt: `original-packet-receipt.json` is historical only. Final fixed receipt will be generated after checks/reviewer probe replay. No main edits.

- Generic store/replace immediately capture a strict LEGACY4 owned snapshot using data descriptors; accessors are rejected without invocation, scope-array values copied, parsed/closed result and array frozen. Enriched codec never receives caller-owned objects.
- OAuth keeps an immutable private issued-credential snapshot. Discovery looks up the exact original object, rejects accessors/mutation via descriptors, then uses only private token/app/version/expiry facts for requests and retained metadata. Caller-owned objects are not frozen.
- Prospective V3 SQL gate/sourceVersion comparison and raw User callback are removed. The retained API is an explicit unavailable FORBIDDEN stub; only token-free current-owner metadata remains. No V3 capability positive is claimed.

Unchanged reviewer genuine owner/AppTx generic store+replace probes now PASS; the original OAuth witness needs a reviewer-owned logging-only null-coalesce because it dereferences undefined candidate after correct rejection. Original v1 logging failure is preserved and not misreported as passing.
