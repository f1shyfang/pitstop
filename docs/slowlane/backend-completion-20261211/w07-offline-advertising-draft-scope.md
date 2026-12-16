# Scope offline Advertising drafts to the active campaign

Advertising R2 and R9 require faithful local drafts and isolation across workspace changes. Mounted component tests reproduced unsaved text carrying over on a new workspace, session or campaign. An earlier save could also clear a later draft after leaving and returning to the same campaign.

The local forms reset on an authenticated scope or campaign change before the next form is painted. A committed scope generation guards the write response and its subsequent campaign list refresh. A late success or error cannot remove a newer campaign's selector or editor, even after an A → B → A round trip. The latest list request still releases its loading indicator. The ad and ad set forms track edits separately so that a successful write only clears the submitted values if the user has made no further edits. Validation retains the draft. Account attachment keeps its existing recovery flow and server authorization.

A new campaign opens automatically when there is no current selection. When another campaign is already open, its editor stays in place. Changing the selection during creation retains the original request key for retries. A transient list failure leaves the open editor accessible. Initial load failures and loss of workspace access still clear the view.

## Verification

The earlier 21-test Calendar run remains historical evidence. Review of the integrated branch on main `8124c63d49f0f02652a7879455a2fe62838e1c2b` exposed a second race after a successful write. Five new cases failed before the repair. A second review reproduced three more cases involving campaign creation and a failed list refresh. The final focused run passed all 42 cases across Settings, local campaign creation, capacity/archive, cancellation and remote stop. This includes a positive check that unedited submitted values still clear. Route type generation and full TypeScript passed. Scoped Biome reported the existing non-null assertion in time conversion.

Requests and auth are controlled in the component tests. No provider traffic, campaign activation, spending or backend contract changes were exercised. Source hashes and compressed test logs are in [the evidence directory](evidence/w07-offline-advertising-draft-scope/).
