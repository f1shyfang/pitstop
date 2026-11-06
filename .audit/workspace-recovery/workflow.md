# Production workspace recovery

Goal: signed-in production workspace bootstrap succeeds; workspace selection, team roster, and saved chat history load and persist after reload without cross-workspace disclosure.

Rigor: high because the shared identity boundary controls access to multiple features. Preserve origin and membership guards and existing production data.

1. Inspect the deployed commit, production request failures and origin configuration. Capture baseline before changes.
2. Reproduce the confirmed cause in an isolated check. Compare production and current checkout before editing.
3. Apply the smallest confirmed repair. Verify it before proceeding to any independent defect.
4. Verify workspace bootstrap, team roster and saved chat reopening. Record separately any unavailable live-account proof.
5. Independently review the decision trail and report remaining release actions.

Scope starts with three dependent journeys and one shared bootstrap boundary. Source changes, configuration repair or data migration are alternatives pending evidence; no architectural change is planned. No implementation fan-out. Existing unrelated checkout changes remain untouched. Production deployment is a separate final approval step if required.
