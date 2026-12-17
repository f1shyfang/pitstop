# W06 | Filter Calendar placements by publication state

The Calendar filter applies to dated placements. It uses the current state and the scheduled time of the current snapshot. A placement that changes state can enter or leave a later page. Refresh to review the full current set. The undated review queue is independent. Changing the view cannot confirm, create, cancel or reschedule a placement.

## Read contract

The Publishing Calendar endpoint accepts one optional `state` parameter from the ten publication states. An unknown, repeated or empty value fails validation. A filtered response echoes the selected state. Omitting the filter preserves the original response and continuation format. A cursor from a filtered page cannot be reused in an unfiltered view or with a different state. The existing workspace, range, time zone, preference and ordering checks remain in force. Current membership is checked on each page. The Planning projection keeps its existing contract.

The repository applies the filter before the page limit. The client starts a fresh read when the selection changes, ignores obsolete replies and retries a failed continuation with its original cursor. An open editor retains ownership of its placement and pending actions even if the row no longer matches the filter.

## Evidence

The [checks and source hashes](evidence/w06-calendar-publication-state/) include the initial failures. On the previous implementation a request for draft placements failed with HTTP 400. The mounted PostgreSQL test created a real workspace, generated a controlled source and opened three reviews. It cancelled one before reading and another between pages. It verified mixed-state boundaries, rejection of changed cursors, the effect of granting and removing membership, and unchanged financial records without a publication attempt.

At `2a77d976b343beef8a0edb472f0ca189dba87ebd`, route generation, TypeScript, scoped Biome and 507 portable tests across 20 files passed. Biome reported 30 warnings. The PGlite fixture covers all ten states and over 100 nonmatches. Independent review passed 185 committed cases and 14 extra controls, including microsecond ties and editor replies arriving after the filter changed.

The initial focused PostgreSQL rerun passed one selected case with 29 unselected. The full run passed 30 of 30, including one historical 37-entry migration rehearsal. The current fixture uses the 46-entry journal. The final database check found zero extra sessions and zero private schemas. Counts overlap. Identity, storage, provider traffic and media inspection used controlled boundaries. There was no live publishing, browser-provider authorization or deployment.
