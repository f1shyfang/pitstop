# Actual worker observer local integration — 5 November 2026

**FAIL before app navigation. Do not proceed to a Clerk/owner run on these observer bytes.** The local check found a concrete baseline compatibility gap; no production helper change or rerun was made.

Artifacts:

- Script: `/tmp/mvp-recovery-worker-observer-local-integration-20261105.mjs` — SHA256 `8bb95f852f1f42098771aeec50ee7a497da26ab38c047fe4928bd91abacf7b95`
- Sanitized observations: `/tmp/mvp-recovery-worker-observer-local-integration-20261105.json` — SHA256 `fe71a34398a2798c560d6f8702066d9b49974306aa1bbd05aa2a0926d1d98c12`
- Actual caller source extracted: `/Users/mf/dev/fastlane-grant-recovery-20261105/.cursor/skills/verify-slowlane/scripts/pilot-competitor-recovery.mjs` — SHA256 `ff29a4b8487fdaf285aea126f598c73cbd21f0e84d4f6d4057781b41e1987b49`

Exact selected Chromium executable: `/tmp/slowlane-e2e-playwright-20261105/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`. Browser reported `156.0.8078.4`. Dependencies came from the reviewed private Playwright installation. No helper top-level imports, environment loader, auth setup or lifecycle code was executed.

## Procedure and concrete result

The harness created only its own ephemeral 127.0.0.1 HTTP server, disposable headless browser, single fresh context with service workers blocked, and blank page. It extracted the actual diagnostic, target observer, worker inventory, bounded-call, classifier, drain and freeze functions from the caller and evaluated those functions in an isolated VM with the real owned Playwright objects. It intended to run direct and nested synthetic worker POSTs and actual freeze attestation, followed by a negative SharedWorker case. A separate passive CDP inspection session recorded actual target metadata without URLs/titles/content.

Before navigation, `Target.getTargets` using the observer's explicit filter (exclude browser/tab, include other targets) returned:

- One `page` target.
- Two **`browser_ui`** targets.
- All three had the same nonempty actual browserContextId, and all had subtype null.

Actual `startSurfaceObserver` rejected the two browser_ui targets as unsupported. It failed with `SURFACE_OBSERVER_START_FAILED`; the pre-cleanup observer snapshot records startedBeforeNavigation false, healthy false, observerLosses 1 and unsupportedTargetsSeen 2. The initial unsupported-type causes are explicit in the reason list. No owner/app navigation occurred, and the local server received **zero POSTs**. No dedicated/nested/shared test phase was entered.

This confirms the actual page identity/context metadata exists in this runtime, but it does **not** validate worker target metadata, closure count equality, healthy CDP lifetime across navigation, or the actual observer's SharedWorker-negative integration. Those remain unexecuted because the initial safety gate blocked correctly.

The two targets' type name is the only classification established here. Their URLs/source/content were deliberately not retained. They must not be presumed benign, filtered out, or treated as a supported execution class without grounded review. The earlier synthetic experiment did not expose this because it retained only worker-like target metadata; the previous pure startup tests fabricated a one-page baseline. This integration check demonstrates why that was insufficient for actual startup compatibility.

## Cleanup and evidence interpretation

The harness finally block closed its exact context/browser/local HTTP server and detached its separate inspection session. Recorded cleanup: `{"browser": "closed", "context": "closed", "server": "closed"}`. No prior process, listener, browser profile or fixture was attached, killed or borrowed. The harness invoked no app cleanup/stopped-proof code because it created no app/Clerk/DB resources.

The actual observer continues to fail closed on context/session/browser closure without an application stopped-state proof. Accordingly, its reason array also contains observer-loss entries from the harness's intentional final cleanup. The pre-cleanup/start observation object was deep-copied and records the initial one observer loss and two unsupported targets; these extra shutdown reasons do not change the concrete initial failure cause.

No non-local context request was observed/blocked. Browser background networking/update/sync suppression flags were supplied; this is not an OS-wide packet audit. No Slowlane, Clerk, database, provider, original fixture or application source behavior was exercised.

## Review consequence

Root and `/root/recovery_design_two` were notified immediately. Current helper bytes should remain blocked for live auth until the browser_ui classification is grounded and any narrow amendment independently reviewed. No production-helper edit was made during this check, and no second browser experiment was started. Original owner-run failures remain unchanged.
