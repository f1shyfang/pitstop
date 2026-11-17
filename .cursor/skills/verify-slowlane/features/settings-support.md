# Settings and local Support

Launch a new default disposable instance with no provider/producer/worker opt-ins,
then run the real authenticated harness with `VERIFY_FOCUS=settings,support`.
Normal development Clerk and UI workspace prerequisites/cleanup apply.

The three shared bootstrap journeys create/rename two workspaces and exercise
both switch entries. Four additional journeys then:

- Choose a different writing language through Settings → Language, wait for the
  actual preferences PATCH, reload and read the persisted version. Switch to the
  separate default-English workspace and back. This proves saved intent; real
  downstream language use needs a separate actual content-generation proof.
- Change an owner workspace notification preference and a personal notification
  preference through their switches. Require successful actual PATCH responses,
  reload both switches and corroborate the persisted workspace/member versions.
  Saving preference intent does not demonstrate email delivery.
- Toggle the device theme and reload; replay all five tour steps, inspect their
  actual page links, finish, reopen/close with Escape, then follow the first link.
  Only that first link is navigated; the other four targets are inspected.
- Inspect Support's contact hrefs without opening them, expand Changelog details,
  save an Idea draft, reload, switch workspace and back, and cancel a draft edit.
  Feedback remains local device storage scoped to the actual account/workspace;
  no feedback, Discord message or email is sent. A fresh other-account browser
  scope, storage failure/cap matrix and actual external contact delivery are not
  exercised by this journey.

Retain screenshots/ARIA, action/network records, readonly preference responses,
explicit excluded journeys and source/cleanup receipts. The driver performs no
API mutations outside UI controls and never changes browser storage directly.
