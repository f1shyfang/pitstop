# Browser acceptance record (in progress)

Environment: task-only Next server localhost:3026, native local database outbound_test_browser on 127.0.0.1:55426, development Clerk account outbound-20261030+clerk_test@example.com. Server inherits DISABLE_EMAILS=true and disabled invitations. Synthetic local Billing catalog priced generation at seven credit units; no Stripe payment or external message was sent. Brand integration is not required or called by these flows.

Observed before the v4 model restart:
- Real development sign-in and authenticated workspace bootstrap succeeded. Saved brief and recipient load through API-backed selectors.
- Saved/reviewed/confirmed context persisted in URL; existing-connection draft persisted across reload.
- A full three-message generation exposed and then verified the worker Billing composition fix: job 1d4ab831-be2c-4b9a-98ff-a73c0a0a4240 recovered its original successful provider attempt, published all three slots, and debited exactly seven credits. Native query confirmed state succeeded, attempt_count=1, obligation debited with published_at. No provider redispatch was used for recovery.
- Initial semantic review passed with a sparse-context advisory. Acceptance stayed disabled until acknowledgement; acknowledgement enabled exact revision acceptance. Full export rejected unaccepted follow-ups. Single-step export succeeded with a copy notice, but the browser bridge clipboard API returned no items, so exact physical clipboard contents are not established by that tool.
- Generated follow-up 1 was correctly blocked for unsupported product capabilities. Clicking review again reused its persisted blocking result; no new validation record/provider job was created. Corrected manual text saved as a new revision.
- Review status was initially displayed on unreviewed slots; fixed identity-scoped rendering was observed to show the blocking result only for its reviewed slot.
- Saving 801 characters preserved all text; server eligibility reported Maximum 800 characters. The other step’s 54-character unsaved buffer survived the save. Initial acceptance became invalidated. Selecting the old initial revision did not restore acceptance.
- Two tabs loaded draft version 6. First tab saved version 7. Second tab’s stale save returned a conflict and kept its 53-character input. Load-current-and-keep-my-text displayed both local and current saved text; using the saved revision was an explicit action.
- At a 390 by 844 viewport, document scrollWidth and innerWidth were both 390; form controls stacked without horizontal overflow. Viewport override was reset.

Screenshots: outbound-browser-oversized-saved.jpg and outbound-browser-conflict-preserved.jpg. These document specific observed states and do not establish full acceptance. Final v4 two-mode generation/review/accept/export, context adoption, selective regeneration, zero-credit review and remaining functional cases are still pending.
