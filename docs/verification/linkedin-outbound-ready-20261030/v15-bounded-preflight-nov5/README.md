# V15 bounded qualification, 5 November 2026

Source: `2296e23098584bd97d72ffb8e8a6914b188dd642`. This is bounded qualification, not full release acceptance. Exact raw bytes are retained as deterministic gzip files; the manifest records raw and archive SHA256 digests.

- Six application generation operations / 18 texts exercised the previous unknown-usage regression in both modes and all three trials.
- Nine application validation trials and cache proofs passed: six harmless proposals pass, three unsupported metrics block.
- Six direct reviewer controls used the exact rejected third-party-usage text three times (all block) and the neutral alternative three times (all pass). They do not substitute for application validation.
- All 18 generated texts received fresh independent grading with the frozen models, rubric and settings. All four final dimensions scored 2 for every text after adjudication; the original individual ratings, including lower ratings, remain intact. All 37 actual grading/adjudication request IDs and completed transport receipts are preserved; no scoring failure or retry occurred.

No score in this bounded cohort counts toward the fresh 540-text release gate. The included helper sources read the user-authorized project key only at execution time; no credentials are archived. Synthetic contexts and loopback-only database resources are used.
