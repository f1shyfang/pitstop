# Original FINISHED readiness versus prerequisite freshness

Primary reads2026-11-16UTC:
https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-container
https://developers.facebook.com/documentation/instagram-platform/content-publishing

Container reference: FINISHED means “The container and its media object are ready to be published.” The publishing guide recommends status polling once per minute for at most five minutes. Neither source establishes a60-second validity TTL for a genuine FINISHED status. The container expiration rule is24hours; this implementation retains its stricter original5-minute processing policy rather than treating that as a renewed provider deadline.

Root source review identified a progress defect in the candidate's invented60s FINISHED filter: after preflight/init/FINISHED in one batch, the next61s batch repeats an8.5s status call and lacks12s headroom for preflight+publish, potentially exhausting five probes. Preserve that behavior as a genuine native RED before repair.

Repair contract: latest exact original known status FINISHED remains readiness within the original initialization processing window, unless a later known status contradicts it. A fresh before_publish preflight still has its separate60s bound, current authority/credential/material/quota checks and reserved phase/headroom pair. No new initialization, publish-after-unknown retry, observation-counter reset, grant or refund follows from retaining readiness.
