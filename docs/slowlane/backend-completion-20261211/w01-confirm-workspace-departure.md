# Confirm member departure from a named workspace

Identity R6 requires members to confirm departure using the actual workspace name. A mounted client test showed that the Leave workspace button sent a membership removal request immediately.

The button now opens a confirmation naming the selected workspace. Cancel and closing the dialog leave membership intact. The confirmation and result are scoped to the current member, actor, session and workspace generation. Switching workspaces, returning to an earlier workspace, or losing membership invalidates the confirmation. A successful current response shows the departure notice before canonical refresh updates the selected workspace.

The focused run passed 24 cases across leave confirmation and existing workspace Settings. Tests cover no request before confirmation, cancel, one confirmed POST, stale responses, session and role changes and current success. Type generation, full TypeScript and scoped lint passed. The existing departure endpoint and server authorization remain the source of membership changes. These client tests use controlled request responses.
