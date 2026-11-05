# Workspace response-loss browser verification

PASS at exact source f80ab9194d56ee4e4b926b946c710d9332159f58, using the canonical isolated launcher, Node24.22.2,16 journaled migrations and an empty workspace baseline. Real synthetic Clerk TEST sign-in; no model/social/media providers, producer fixtures or existing user app/database.

Chromium CDP paused the actual first UI workspace-create response. The real upstream200 JSON returned the owner workspace, then Fetch.failRequest prevented delivery to the browser. The UI showed its error and retained the same form/input. Retrying through the UI used the same UUID and returned200 with the exact original workspace. No request headers or response bodies were fabricated. Playwright could not expose Sec-Fetch-Site; the report records this observation limit, while the normal unchanged server guard processed the actual request.

The complete flow also created a second workspace, renamed/switched/reloaded, and observed third fresh create409. Read-only database proof found exactly2 source operations,2 grants and2 permanent slots. Each workspace has exactly one creation audit, grant audit, opening header and linked opening audit. Original failed-delivery operation matches exactly one source/grant/slot. No third workspace persisted.

All six stages passed. Request/CDP settlement, exact Clerk cleanup, final doctor and owned local cleanup passed; run manifest is cleaned and scratch absent. Evidence remains private under /tmp/mvp-workspace-response-loss-browser-20261105/run-06/ (0700 directory,0600 files).

Earlier run01/02 route.fetch403 failures, run03 metadata-observation failure with exact committed-operation reconciliation and cleanup, run04 wrong alert locator, and run05 bigint assertion failure remain failed evidence. Run05 driver initially failed its cwd preflight before fixtures; it then used the canonical/private/tmp adapter path. No failed result was rewritten as passing. Final run06 is the standalone complete proof. This covers response-loss retry within the current page, not reload/cross-tab intent persistence or the whole backend plan.

Independent source reviews cover the full CDP helper and subsequent metadata/alert/bigint deltas. Current-head CI is still pending; PR100 must not merge until green.
