# Device theme recovery

Settings-S05 uses the existing `fastlane:dark` browser preference. Both Home and Settings expose the same switch and apply the selected theme to the app shell. It is device state, independent of workspace membership and server preferences.

On first render the app reads the saved boolean. It never writes a default as a side effect of mounting. A missing value uses light mode. Invalid data is left untouched until a user chooses a replacement. A denied read offers a retry. A failed write keeps the choice for the current view, explains the reload risk and offers to save again. Recovery remains available on the two switch pages without blocking sign-out or workspace controls.

## Checks

The [source manifest](evidence/w09-device-theme-recovery/source-sha256.json) covers `3b71ec2edaa0454142499fb9f67ddceb3a396750` against `da9bb35ca0a0e92f978c1e01281ac2c12e595f54`. The [log index](evidence/w09-device-theme-recovery/log-sha256.json) includes the incremental failures, comparison against original source and passing runs.

The same ten mounted tests failed against the original app and passed after the fix. They include reload, both control surfaces, corrupt values, blocked reads, failed writes and recovery. The combined five-suite run passed 40 tests, plus route generation, TypeScript and scoped Biome. Independent review passed fifteen mounted checks including five additional controls for page changes, workspace transitions and preservation of device values.

The first combined Home and Settings run found two setup failures. The success fixture returned a non-UUID and left its session marker in place. The upstream workspace creation change contains the fixture correction, a separate malformed-reply check and the failed logs. The integrated theme candidate `564dfa7236a3ac3b943a07ec28e4025ccacc6374` against `d567d44810f4a9fdae8ecafb7e069bc724bba6d2` passed route generation, TypeScript, scoped Biome and 161 checks in 12 files. This wider set emitted the same React `act` warnings as the workspace run. Counts overlap.

These tests mount the actual React components using controlled storage, navigation and identity. They do not prove persistence on every browser or under changes to browser privacy settings.
