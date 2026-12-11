# Local browser acceptance plan

Environment: localhost:3026; local native database outbound_test_browser on 127.0.0.1:55426. Development Clerk instance and synthetic +clerk_test accounts only. DISABLE_EMAILS=true inherited by the dev process, invitations disabled. No production data, storage uploads, messaging or deployment.

Cases and expected outcomes:
1. Real sign-in, authenticated bootstrap and outbound empty workspace. Saved records scoped to selected workspace.
2. Manual brief/prospect capture, reviewed context/conflict resolution/exact confirmation. Both draft modes persist after reload.
3. Whole generation and selective regeneration show correct candidates and quote. Existing selected edits stay intact.
4. Save oversized draft intact; live counts and blocking structural findings. Failure retains unsaved text.
5. Real semantic validation, warning acknowledgements, exact acceptance and copy/export. Clipboard fallback exposes same server-authorized exact text.
6. Existing-connection downstream acceptance invalidates after upstream edit. Current upstream acceptance remains after later-slot edits. Reselecting old revision does not restore acceptance.
7. New context adoption invalidates acceptance; old text survives. History/cursor pages remain deterministic.
8. Provider unavailable/retry/cooldown states truthful. Failed requests do not claim success.
9. Two-session edit conflict keeps local input and offers reconciliation. Workspace/sign-out during pending request suppresses stale content/toasts.
10. Deletion during work fences late publication and purges content while financial cleanup remains durable.
11. Keyboard, focus, status announcements and narrow viewport; unsaved-navigation protection.

Each case requires observed browser evidence and actual persisted/API effects. Unit mocks, screenshots of empty containers and skipped cases do not pass acceptance. Independent coverage/source review follows integration and can add cases.

Additional independent-review cases:
12. Exhausted generation credits still permit free validation/acceptance, with no ledger debit.
13. Concurrent identical validation attaches once; completed pass/block cache reuse makes no extra provider invocation.
14. Duplicate generation creates one job/result/charge. Stale output and validator upgrades cannot revive eligibility.
15. Cross-workspace ID tampering is denied; membership loss during pending work never publishes and cannot starve other workspaces.
16. Brand disabled/unavailable throughout. A trusted runner loop executes admitted work independently of browser polling.
17. Slow-success/transient retries fit the configured HTTP invocation budget.
