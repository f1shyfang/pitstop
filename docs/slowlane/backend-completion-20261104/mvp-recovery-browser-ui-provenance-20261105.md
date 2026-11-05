# Browser UI provenance and narrow launch amendment

Result: localhost-only actual observer integration PASS with all installed Playwright defaults preserved, dedicated/nested workers fully closed, and shared worker correctly rejected. No app, Clerk, DB or provider operations. No live owner rerun. Independent review required.

## Provenance
Exact reviewed Chrome 156.0.8078.4, Browser.getVersion revision f842f52ef39fd97b449eb27cff414bf05a98ddce. Baseline had two browser_ui targets with scheme chrome: and host omnibox-popup.top-chrome, subtype null, in the owned context before navigation, at local page, and after about:blank. Only GET / reached the synthetic server. This identifies internal omnibox UI, but does not prove that such targets cannot initiate app-origin requests. No target-type exemption was added.

Exact Chromium source: [omnibox feature definitions](https://chromium.googlesource.com/chromium/src/+/f842f52ef39fd97b449eb27cff414bf05a98ddce/chrome/browser/ui/omnibox/omnibox_next_features.cc) lines 48/52 define WebUIOmniboxPopup and WebUIOmniboxAimPopup enabled by default; lines 272–288 read those flags. [UI configuration](https://chromium.googlesource.com/chromium/src/+/f842f52ef39fd97b449eb27cff414bf05a98ddce/chrome/browser/ui/webui/omnibox_popup/omnibox_popup_ui.cc) lines 106–113 gates this UI on those and other features. Downloaded exact source is retained in /tmp/mvp-recovery-browser-ui-source-20261105. Disabling the two enabled features removed both internal targets in all three local provenance snapshots; no promise for arbitrary Chromium revisions is inferred.

## Actual helper delta
Only caller changed for this amendment: added recoveryChromiumArgs() and used its result at chromium.launch. Lifecycle unchanged. The function reads the installed Playwright coreBundle.js, isolates exactly one Chromium switches module and its literal disabledFeatures array, strips whole comment lines, JSON-parses without eval, validates nonempty alphanumeric string entries, and adds exactly the two omnibox features. Changed/unrecognized syntax refuses startup; no partial or empty fallback. The read-only installed dependency was not changed.

Installed Playwright coreBundle.js lines 36169–36228 define 18 disabled features. Lines 44735–44800 append custom args after defaults without merging. A plain two-feature switch could replace defaults; final custom switch is instead a complete superset. Actual DEBUG=pw:browser launch output confirms 18 original defaults and the final 20-feature superset, difference exactly WebUIOmniboxPopup and WebUIOmniboxAimPopup. Sanitized feature-only evidence is preserved separately; no full process command line is needed in the report.

Six pure negative parser cases rejected: missing/duplicate module, changed initializer shape, empty array, computed value, invalid feature name. Node syntax and git diff --check passed.

## Actual integration
Harness extracts unmodified observer functions AND recoveryChromiumArgs from the actual helper; it does not execute top-level application/auth code. Launch uses exactly the production options (headless, exact executable, extracted args), no extra launch flags. Owned synthetic localhost server only; context routing rejects outside-origin requests. Baseline inventories contain the owned page only and real context IDs/subtype metadata. CDP stays healthy across local navigation and parking.

- Dedicated: 1 worker / 1 dedicated target born and closed; zero live inventories after actual freeze; no observer losses or unsupported targets.
- Nested: cumulative 3 workers / 3 dedicated targets born and closed; zero live inventories after freeze; no losses or unsupported targets.
- Shared: unsupported target observed and mutationUnknown sticky; actual freeze rejected with SURFACE_FREEZE_FAILED. No waiver for shared mutations.
- All exact context/browser/server cleanup fields closed. Outside-origin blocked requests: 0.

A preliminary two-feature-only candidate passed but is NOT the final proof. Two setup attempts to inspect Browser.getBrowserCommandLine refused because this installed Playwright does not set --enable-automation; they closed exact resources and navigated nowhere. Final proof reads actual emitted launch switches from Playwright debug output instead, adding no automation flag. The earlier original observer integration FAIL remains retained separately.

Limits: synthetic worker behavior only; no claim about the identity of workers from failed owner runs, no application auth/network verification, and no guarantee browser UI is harmless. Strict lifetime unsupported-target detection remains unchanged and will reject any remaining/new browser_ui target. Existing mutation outcomes and native stop/reconciliation gates unchanged.

## Artifacts and SHA256
- `/Users/mf/dev/fastlane-grant-recovery-20261105/.cursor/skills/verify-slowlane/scripts/pilot-competitor-recovery.mjs`: `b89d9e5a05a12f505550b12891634e3448a23a29cf1692d26be4c84095aa2adc`
- `/Users/mf/dev/fastlane-grant-recovery-20261105/.cursor/skills/verify-slowlane/scripts/pilot-recovery-lifecycle.py`: `c3c58c1dd1e3e521a9bc1ae77578984279825b1850d37bbf4fb8d48a0b668818`
- `/tmp/mvp-recovery-browser-ui-provenance-20261105.mjs`: `4e23dcad063e87ca315eabef2eb4b2d74b2f56932ca0692a4dc672916780f0fc`
- `/tmp/mvp-recovery-browser-ui-provenance-20261105-baseline.json`: `3a1c186cedb92caec9f7bf9fd19798102d0521f333f8082f705011ffdb49bca3`
- `/tmp/mvp-recovery-browser-ui-provenance-20261105-disable-omnibox.json`: `1e4cba4a03d87ec6c323a8eace04553e02333ce1d9fbee84ffa27f505e8e66db`
- `/tmp/mvp-recovery-worker-observer-local-integration-20261105-preserved-defaults.mjs`: `af63acf601959368ec8868d984fc12eeba6b1e5658dea1041f6cea7756b5dd68`
- `/tmp/mvp-recovery-worker-observer-local-integration-20261105-preserved-defaults.json`: `497ef82483cef2827fd7d81ff97d6353ae9e96424cd357129762aff9c8176f6e`
- `/tmp/mvp-recovery-worker-observer-local-integration-20261105-preserved-defaults-switches.json`: `fe939ae3d9ce892d7bc9b6dcd6ec5a36e07a6ebbea7f2acf618d85957620d87e`
- `/tmp/mvp-recovery-browser-ui-parser-tests-20261105.mjs`: `de428c2ee20dfac9a99ce79d0966519dd6d5d5b3a615690e6448080d18b15f6a`
