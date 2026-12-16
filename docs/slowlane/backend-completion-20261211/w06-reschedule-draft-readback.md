# Reconcile a saved Calendar reschedule

Rescheduling saves a new draft and retires the previous job before the user confirms a new publishing time. The previous schedule is no longer a valid cancellation target. If creator options expire in transit, Calendar needs to show the new draft while withholding confirmation.

## Result

- The editor checks the reviewed placement, draft state, next revision, time zone, offset and exact chosen instant. An in-flight write survives creator option expiry. A matching response refreshes Calendar, respects changes to consent or the review and allows cancellation of the actual draft.
- An uncertain or inconsistent reply disables the old actions. The editor offers a fresh read. A Calendar row alone cannot authorize a cancellation. When a placement has moved days, the open editor and the calendar use the latest observed revision, including after a failed page load or a late earlier response.
- Confirmation, cancellation and later delivery states can supersede the draft without another increment. Closing the editor cannot restore the old scheduled time. The remembered rows are scoped to the active calendar view and submitted reviews. Reloading the application requires fresh reads.

## Verification

Source `749a38726685878ceba88e299c540002a9f83c4e` on `205ca5e34081b9bff77b7c823c0edc4c7909cc5c`. Route generation, TypeScript, scoped Biome and 326 checks in 12 suites passed. Independent review passed 193 committed cases and 74 additional controlled cases. They include the earlier five option-expiry timing checks, both page and editor response orders, conflicting state, missing pages, a moved draft and scope replacement. Counts overlap.

The [verification archive](evidence/w06-reschedule-draft-readback) covers all four changed files and 32 log pairs. The first client run had 41 failures, including changed notification-count expectations for the extra draft read. Thirteen remained before the first 167-case pass. Independent ordering probes prompted eight more cases. Seven failed initially, two still failed when an obsolete response retired the editor, then all eight passed. Each of those focused runs excluded 113 other cases. Two independent checks initially matched an unrelated row at the same time. Corrected assertions identify the distinct rows.

Session, time and network results were controlled. No native scheduling change, provider contact, live posting or signed-in browser verification is claimed.
