# Device theme recovery

Settings-S05 uses the existing `fastlane:dark` browser preference. Both Home and Settings expose the same switch and apply the selected theme to the app shell. It is device state, independent of workspace membership and server preferences.

On first render the app reads the saved boolean. It never writes a default as a side effect of mounting. A missing value uses light mode. Invalid data is left untouched until a user chooses a replacement. A denied read offers a retry. A failed write keeps the choice for the current view, explains the reload risk and offers to save again. Recovery remains available on the two switch pages without blocking sign-out or workspace controls.

## Checks

The [source manifest](evidence/w09-device-theme-recovery/source-sha256.json) covers `3b71ec2edaa0454142499fb9f67ddceb3a396750` against `da9bb35ca0a0e92f978c1e01281ac2c12e595f54`. The [log index](evidence/w09-device-theme-recovery/log-sha256.json) includes the incremental failures, comparison against original source and passing runs.

The same ten mounted tests failed against the original app and passed after the fix. They include reload, both control surfaces, corrupt values, blocked reads, failed writes and recovery. The combined five-suite run passed 40 tests, plus route generation, TypeScript and scoped Biome. Independent review passed fifteen mounted checks including five additional controls for page changes, workspace transitions and preservation of device values.

These tests mount the actual React components using controlled storage, navigation and identity. They do not prove persistence on every browser or under changes to browser privacy settings.
