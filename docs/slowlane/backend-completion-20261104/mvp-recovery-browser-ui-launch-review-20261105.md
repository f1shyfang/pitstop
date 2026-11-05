# Independent browser-UI launch amendment review

**PASS — narrow launch amendment on the actual caller bytes.** No required fix identified. This does not approve a fresh Clerk run or establish actual owner-recovery acceptance; Root retains that decision.

## Exact bytes and delta isolation

Checkout `/Users/mf/dev/fastlane-grant-recovery-20261105`, HEAD `3e2ce8219b47682d9258f1d190fbcbbc4abe6531`.

- Caller SHA256: **`b89d9e5a05a12f505550b12891634e3448a23a29cf1692d26be4c84095aa2adc`**.
- Lifecycle SHA256 remains **`c3c58c1dd1e3e521a9bc1ae77578984279825b1850d37bbf4fb8d48a0b668818`**, unchanged from prior independent review.

I independently removed only the new recoveryChromiumArgs function/comment block and its launch args property in memory; the reconstructed caller SHA256 is exactly the previously reviewed `ff29a4b8487fdaf285aea126f598c73cbd21f0e84d4f6d4057781b41e1987b49`. This establishes that the incremental change is only feature-argument construction/use: target filters, unsupported-target/sticky gates, request outcome semantics, freeze/stop/readback and cleanup remain byte-for-byte unchanged. No reconstructed file was written.

Working-tree status still includes the two reviewed tracked helper/lifecycle modifications and the separately known untracked pycache directory. No whole-checkout cleanliness claim is made; I did not alter any of them.

## Grounding and preservation of defaults

Reviewed `/tmp/mvp-recovery-browser-ui-provenance-20261105.md`, the retained exact-revision Chromium source copies, installed Playwright coreBundle.js, failed original local integration and final preserved-defaults integration script/result/switch evidence.

The retained baseline Browser.getVersion identifies Chrome 156.0.8078.4 at Chromium revision `f842f52ef39fd97b449eb27cff414bf05a98ddce`. Its blank, local page and parked snapshots contain the owned page plus two `browser_ui` targets with chrome scheme and host omnibox-popup.top-chrome. That supports internal omnibox provenance; it is not evidence such targets are incapable of app-origin effects.

The retained exact-revision source defines WebUIOmniboxPopup and WebUIOmniboxAimPopup enabled by default and uses their predicates in the popup UI gate. Official source references are [omnibox feature definitions](https://chromium.googlesource.com/chromium/src/+/f842f52ef39fd97b449eb27cff414bf05a98ddce/chrome/browser/ui/omnibox/omnibox_next_features.cc) and [popup UI configuration](https://chromium.googlesource.com/chromium/src/+/f842f52ef39fd97b449eb27cff414bf05a98ddce/chrome/browser/ui/webui/omnibox_popup/omnibox_popup_ui.cc). The web tool could not open those Gitiles URLs during this audit; source statements here were checked against the supplied retained local copies, not represented as an independently fetched remote revision.

The new function reads the installed Playwright bundle as data, identifies exactly one Chromium switches module and its literal disabledFeatures initializer, strips whole comment lines, JSON-parses without eval, validates a nonempty array of safe feature names, and returns the deduplicated original set plus exactly those two features. Missing, duplicate or changed syntax refuses startup rather than constructing a partial fallback. Dependency code is not executed by the parser, and no installed package is modified.

I read installed Playwright's actual defaults module (18 feature names) and launch argument assembly: defaults are appended first and custom args later, without feature-list merging. An isolated two-name switch could therefore lose defaults. The final full-superset switch avoids that. Retained actual emitted-launch feature evidence has all 18 original names, exactly 20 final names, with set difference precisely WebUIOmniboxPopup and WebUIOmniboxAimPopup. I independently compared those sets. No browser flags weakening web security, mutation guards, auth or observer policy were added.

## Actual retained observer integration

Final synthetic integration extracts the actual new launch function and existing observer/freeze functions from the exact caller. It uses the selected executable and same production headless/executable/args options; it does not execute application/auth top-level code. Its local request ledger is explicitly synthetic; it does not claim to verify real app route behavior.

Retained result `/tmp/mvp-recovery-worker-observer-local-integration-20261105-preserved-defaults.json` SHA256 is `497ef82483cef2827fd7d81ff97d6353ae9e96424cd357129762aff9c8176f6e`, binding caller hash b89d9e5a… above.

- Startup passes with exactly the owned page and healthy pre-navigation discovery.
- Dedicated worker proof: 1 seen/closed Worker and dedicated target, zero live surfaces and matching inventories, no loss/unsupported history or mutationUnknown.
- Nested proof: cumulative 3 seen/closed Workers and targets with the same complete conditions.
- Shared-worker negative: unsupported appearance remains sticky after closure and actual freeze rejects with SURFACE_FREEZE_FAILED. The launch change does not exempt a target type or fabricate successful outcomes.
- Retained metadata shows actual browser-context IDs and null subtype for supported targets, page-only snapshots after parking, and the shared target when alive.
- Context/browser/local server cleanup all report closed; no outside-origin request was reported.

The earlier original integration remains failed, and the preliminary two-feature-only trial is not used as final proof. Disabling two observed enabled features is a grounded launch configuration for this exact runtime; remaining/new internal UI targets will still fail the strict gate. It is not a guarantee for arbitrary Chromium versions or real auth behavior.

## Independent safe checks

- Node syntax and git diff whitespace checks: passed.
- Executed only the pure parser negative-case script, after reading it: all six malformed missing/duplicate module, changed initializer, empty array, computed entry and invalid feature-name cases rejected.
- Independently verified exact reconstruction to previously reviewed caller hash, unchanged lifecycle hash, final integration helper hash and all default/added feature sets.
- Inspected final integration script/results; did not rerun any browser experiment.

No browser, app, DB, Clerk, provider, lifecycle/process-control, source/index/ref or package modification occurred. Only this requested report was written. A fresh Root-authorized owner run on committed reviewed bytes remains a separate gate, and prior failed-run results must remain failed.
