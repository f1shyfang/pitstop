# Technical specification review dispositions

Input review: [Initial technical review](reviews/tech-spec-review.md), reviewed spec SHA-256 `240e138b744924447d1b8516460c76777303498c0ab612ebc674feb12a49ae17`. Both medium findings accepted; no implementation performed.

| Finding | Revision |
|---|---|
| SPEC-SOL-01 — undefined profile projection | Added nullable users display_name/image_url/profile_synced_at fields, trusted Clerk bootstrap source and null/clear/provider-failure semantics. GET me, member roster and audit join last-known current display mirrors. Audit actor ID is immutable; displayed name is explicitly current rather than historic. Neutral null rendering is defined; invitation verified-email checks remain fresh and independent. |
| SPEC-SOL-02 — generic cursor mismatch | Replaced generic cursor with explicit endpoint kind/timestamp/UUID format; workspace joined_at+workspace_id ASC, member joined_at+membership_id ASC, invitation created_at+id DESC, audit created_at+id DESC. Defined strict cursor validation, tuple SQL comparisons, limit+1 derivation, actor/tenant predicates, selected-summary union without changing page cursor, client deduplication and concurrent page behavior. |

Revised exact hash is supplied in review request. Await independent re-review before implementation plan.
