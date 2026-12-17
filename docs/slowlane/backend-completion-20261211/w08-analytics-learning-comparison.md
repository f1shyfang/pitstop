# W08 | Review an Analytics comparison

Open **Review comparison** on a learning or the associated Planning decision to inspect the measured window and each campaign, format or avatar. The saved comparison distinguishes a measured zero from missing impressions, likes or comments. It explains incomplete intervals, differing sources or metric definitions, tied leaders and missing coverage. Rows without the selected ID are counted separately. Older records retain their saved totals with a warning about missing observations.

The existing heuristic requires at least two comparable candidates. Each needs 1,000 impressions and 20 engagements. Engagements are likes plus comments. The calculation compares rates by multiplying integer totals across candidates, preserving differences smaller than floating-point precision. A tie for the highest rate has no winner. A tie below a unique leader is allowed. The current status still determines whether the result can support a new Planning handoff. A historical comparison cannot reauthorize one.

## Verification

The [evidence](evidence/w08-analytics-learning-comparison/) preserves the four original failures, fixes and six source hashes. At `b04891d9dd159a5bd0b58f9d2e0c50da54d3d6f1`, 318 portable tests passed across 20 suites. Route generation and TypeScript passed. Scoped Biome reported one warning. The 46-entry PostgreSQL Metrics suite passed 30 cases. The independent run covered 90 committed tests and seven additional controls. The controls compared winner IDs and exact totals with the previous algorithm across 5,040 input orders, including 351 unique-winner results. They also exercised large adjacent rates, a disabled source, legacy records and both review surfaces. Counts overlap.

The route and browser-component tests used controlled identity, transport and entitlement boundaries. The database tests ran against isolated local databases. There was no live provider run, signed-in browser run, new sharing, billing change or deployment. This increment does not establish an experimental or causal result.
