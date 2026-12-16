# Closed observation ownership and physical credential expiry

This is an additive external implementation revision. It changes no schema, original reservation, accounting matrix, provider permission or caller authority.

The closed HTTP executor constructs each normal outcome and validates it through the strict Instagram outcome schema. That parser creates fresh owned objects and arrays. Only that parsed clone is recursively frozen and stored in the private observation registry. The exported getter returns an immutable owned view; its outer wrapper is not the only freeze boundary. No caller-owned or provider-owned object is frozen as a side effect.

A public observation is different: its frozen opaque handle identifies a private WeakMap entry containing the original scalar fact. The executor freezes a new `public_fact` wrapper around that exact existing handle. It never serializes, JSON-clones or structured-clones the handle. Purpose, original operation, source phase, fence and digest checks remain in the existing private getters and SQL writer. Freezing is ownership protection, not an alternative authority proof.

The native observer used for verification only applies recursive `Object.isFrozen` checks to values returned through the genuine writer boundary. It does not change a provider ID, mutate an observation, manufacture a handle or expose credentials.

For expiry, each genuine credential read captures one wall-clock and one physical-clock position before its first await. It derives a physical cutoff from the earlier of the actual outer credential expiry and retained Facebook User expiry. A worker invocation retains the minimum cutoff across all of its at most four phases and every reauthorization. A later wall-clock rollback, current read or new phase can shorten that limit but cannot renew it within the invocation.

After acknowledged authorization COMMIT and immediately before the physical fetch, the executor checks the exact original parsed reviewed-use manifest and current app/version, the private current keyring-configuration fingerprint, actual wall expiries, the invocation/claim/current physical expiry minimum, signal and original batch budget. It adds no SQL hop or fresh budget. Already obtained evidence and original terminal accounting retain their separate immutable proof path and do not depend on optional current provider configuration.

The current source correction still requires its scoped native dispatch controls and final public-receipt path verification. It does not claim a deterministic native database-clock rollback reproduction or live provider acceptance.
