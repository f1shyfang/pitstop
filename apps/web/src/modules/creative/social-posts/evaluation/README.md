# Offline social quality review

This CLI only reads local JSON. The 50 synthetic briefs in `briefs.json` are reserved for evaluation, 25 per platform. Keep them out of tuning, prompts used as examples and retrieval indexes. For each case use the stated takeaway as the approved synthetic supporting fact, no additional product claims, and a plain, professional, helpful voice. Before collecting outcomes, bind an approved Brand revision and at least two rights-cleared relevant examples per platform for retrieval. Keep the same brief and support for both modes. Record those bindings, release versions and holdout checks under an immutable corpus ID.

From this directory on Node 24, use private files outside the repo.

```sh
printf '%s\n' '{"source":"fixture","model":"sim-1","prompt":"p1","corpus":"fixture-1"}' > "$PRIVATE/settings.json"
node score.ts "$PRIVATE/settings.json" > "$PRIVATE/plan.json"
node score.ts "$PRIVATE/settings.json" "$PRIVATE/reviews.json" > "$PRIVATE/report.json"
```

Freeze the plan before generation. Retain its input hash and the exact scorer commit. Use `reviewed-model` only for separately authorized, permissioned runs with a named reviewer, spend ceiling and reconciled receipts. Do not mix sources. This command cannot authorize or make model calls.

## Review protocol

Keep the three first-attempt outputs in slot order in approved storage. Two independent reviewers assess each slot. Mark every defect that prevents use after local wording, punctuation or line-break edits. Require relevance to the specified audience, objective and takeaway, fidelity to the agreed voice, and clarity without restructuring. Flag unsupported claims, copying, structure or central angle changes, and other blockers such as length or rights. An empty defect list means usable. Resolve different defect sets with one independent adjudicator. Record their final list under `adjudication` on that slot only.

Use this shape for a reviewed slot.

```json
{
  "reviews": [
    { "reviewer": "r1", "defects": ["voice"] },
    { "reviewer": "r2", "defects": [] }
  ],
  "adjudication": { "reviewer": "r3", "defects": ["voice"] }
}
```

Supply `reviews.json` with the frozen `input_hash`, `attempts` and `negativeCases`. For success replace the entire `outcome` below with an object containing `variants`, an array of exactly three reviewed slots. Use opaque IDs and noncontent failure codes.

```json
{
  "input_hash": "replace-with-plan-hash",
  "attempts": [
    {
      "mode": "brand_only",
      "id": "brief-01",
      "attempt": 1,
      "outcome": { "failure": "timeout" }
    }
  ],
  "negativeCases": [
    { "mode": "rag", "id": "irrelevant_retrieval", "observed": "block" }
  ]
}
```

Independently exercise each condition in the plan's failure map, supplying the actual observed outcome code. Skip irrelevant retrieval for Brand-only. A missing negative result fails the check. Quality failures and omissions stay in the fixed denominator. A brief passes with one usable slot. Report the proposed 80% target separately for each mode and platform. Inspect the individual defects and negative checks even if the quality rate meets target. No score grants rollout approval.
