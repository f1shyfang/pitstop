# Recover pronunciation recording attachments in Brand

A failed upload retains the selected file, pronunciation and current workspace so the user can explicitly retry. Once an upload yields a ready asset, retrying the attachment reuses that exact version. The client checks the returned profile and revision before reporting success. An uncertain write keeps its request key and body even after unrelated edits. A definite attachment conflict requires an authoritative profile reload and explicit replacement consent, followed by a new key and revision. Each new check revokes previous consent. A denied read cannot restore an earlier revision's authority. A rejected write cannot be retried under a replacement workspace, actor or generation.

## Verification

The initial lost-file case failed before the repair. Five additional review failures exposed replay and confirmation problems. A subsequent failing check reproduced the rejected revision being sent again after reload. The next repair covered an uncertain response after a fresh, consented attempt and the difference between a recording conflict and an unrelated edit. An initial full type check rejected an unguarded test-body parse. After checking the request was a JSON string, route type generation, TypeScript, focused Biome and all 92 cases passed at `86b62d21c561ec2661a7bbd7e96e2e044f18c6d0`.

A further independent case reproduced a denied second reload leaving the first review active. It failed before correction. At `fc477cf0bf2af44e62aaa771f89c131d1a7dab8d` on `385127361c587aaa63978bf06d43b196ce519dbb`, 93 tests passed in all five Brand client suites. Independent review passed 24 focused cases including a failed recheck followed by revision seven, fresh consent and no reupload. [Hashed evidence](evidence/w02-brand-recording-recovery) preserves earlier unsuccessful attempts. Counts between runs overlap.

These tests use controlled upload, profile and request boundaries. They do not verify actual private bytes, media probing, provider delivery, signed-in browser behavior or native database writes. The separate rich Brand Kit remains deferred.
