# Meta activation amendment review

Author: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning.
Independent reviewer: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning, separate reviewer managed by coordinator.
Reviewed proposal: `activation-amendment.md` at `b78c8a334b8ea2f6843e45ecdbc1f4a7514cf152`.
Verdict relayed by coordinator: CHANGES REQUIRED, one high-severity finding; remaining proposal sound.
Author revision for rereview: `bcf6c79ccbe9fcba189646817c17cf7ac598c742`.
Final rereview verdict: APPROVED, no blockers. Independent GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning reviewed amendment `bcf6c79ccbe9fcba189646817c17cf7ac598c742` and disposition record `5ff1cf82deb7cfb953f30144011b30d13848e428`, as relayed by coordinator. Exact-membership checks/tests resolve the high finding; the residual external post-read race is disclosed.

## High finding and disposition

Finding: validating only expected local children misses additional remote ad sets/ads. Activating the campaign could enable unintended remote children, including a later-page child not present in the local snapshot.

Disposition: require complete authoritative paginated enumeration of every remote campaign ad set and every ad in every enumerated set at both review and immediately before final campaign activation reservation/dispatch. Validate workspace-account-parent association and exact ID membership against the immutable snapshot. Extra, missing, inaccessible, inconsistent, incomplete or truncated results block; expected-child GETs alone are insufficient.

Bounded fail-closed limits: existing 100 ad sets, 100 ads per set/500 total and at most 100 pages/traversal. A continuation/unproven completion at a bound, timeout or runner verification window end never permits subset activation. Persist sorted membership/fingerprint/time; final verification independently repeats fresh complete enumeration. Unsupported pagination/list permission/completeness semantics blocks activation.

Required tests added: unexpected active ad set; extra paused set; extra ad in a known set; extra child on later page; missing/inaccessible child/page; truncated/incomplete/looping/duplicate pagination; continuation beyond bound; wrong account/parent; partial inventory at timeout. All block the final campaign request even when locally expected objects validate individually.

Residual disclosed provider race: another operator can add/edit a child after final complete enumeration. SDK status-update support supplies no atomic hierarchy compare-and-set; do not claim immunity or atomic zero-spend guarantee.

No code or live provider calls made by this documentation task. Activation amendment gate is complete. Under root's conditional GO, GPT-6 Luna (`gpt-6-luna`), high reasoning may implement the approved activation amendment; a fresh independent GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning must review code and fixes. Approval is a design gate, not evidence that activation is implemented or live verified.
