# Additive implementation revision: hashtag scope across app changes

Observed 2026-11-16 UTC through official Meta documentation (primary reads in this resumed turn before 10:29:56Z). This revises the external implementation only. The original c8519baf contract packet and its original proposed independent-app test remain historical and unchanged.

Primary Hashtag Search: https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/hashtag-search

The stated 30 distinct hashtag rolling seven-day limit is on behalf of the professional account. Exact excerpt: “on behalf of an Instagram Business or Creator Account”. Repeating the same tag does not renew its original seven-day timer. Top Media and Recent Media queries count even without a resolver call. This page does not establish an independent allowance per Meta app.

Primary Top Media: https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-hashtag/top-media

The required user_id identifies the professional account performing the query. Exact excerpt: “The ID of the Instagram Business or Creator Account performing the query.” This read was successful. Accessible primary sources did not establish whether the existing Facebook Login professional ID is identical across different apps. IG User / recently_searched_hashtags reference attempts were unavailable or HTTP429; they are not evidence of global identity or independent app quota.

Root-approved conservative implementation: the authoritative local bucket is unique on product and verified professional subject, with app ID retained as original provenance. A separate immutable deployment/product pin fixes the first app used by a genuinely validated, committed tag attempt. A later configured app cannot create a fresh local window: absent genuine cross-app identity migration, its new attempts fail before the first provider GET. The pin cannot commit without an actual same-transaction validated attempt. This is deliberately limited to the current single-configured-app deployment; it does not claim cross-app identity equivalence or provider-wide complete quota visibility.

The original 30/7-day shared-subject cross-workspace controls remain required under READ COMMITTED, REPEATABLE READ and SERIALIZABLE. A differently configured app is now a fail-closed history-preservation control, not an independent-window positive. Actual provider errors/429 remain authoritative; local accounting never reserves remote capacity or proves quota unused by other clients. The server counts uncertain committed attempts and does not reset them on review rollback, cancellation, reconnect or operator configuration changes.
