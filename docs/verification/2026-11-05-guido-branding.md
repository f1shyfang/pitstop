# Guido branding — 5 November 2026

Renamed the assistant from Relay to Guido across navigation, chat/composers, status and error messages, Brand, Strategy, Billing, Publishing connections, identity settings, approval policies and the Dataset answer UI. Both general chat and dataset research prompts now introduce Guido. Existing API paths, policy keys, storage keys and implementation identifiers remain compatible.

The focused web suites passed 85 tests with one skipped native test; the dataset answer suite passed 12 tests. Changed web source passed Biome. The existing DotGothic16 declaration warning remains unchanged. No new behavior or provider calls were introduced.

The production app shell was rendered using deterministic identity/API mocks to verify the Guido composer and Ask Guido link and capture the updated marketing preview. This is component evidence, not a live authenticated production account or model response.

The release snapshot retains baseline Dataset functionality, excluding concurrent unfinished Dataset changes in the shared workspace. The landing-page copy includes the current Guido wording.

Final production deployment `dpl_6ihtJH2F2fLJhQDRcUEHjqYyPTmu` is READY and aliased to https://pitstop.michaelfeng.me. Remote production build and TypeScript checks passed. Anonymous production Chromium checks passed at desktop and mobile widths, with no visible Relay copy or horizontal overflow; Start with Guido opens the real sign-up email form. Evidence: `/tmp/guido-production-20261105/`. The live preview image checksum matches the verified release asset. The Dataset component suite also passed all three tests after the uppercase answer label changed to GUIDO.
