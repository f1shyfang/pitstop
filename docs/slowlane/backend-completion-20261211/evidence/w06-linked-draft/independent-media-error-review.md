# W06 owning media error translation — bounded source PASS

Independent read-only review2026-12-11. Source errors.ts SHA256322684c855b616da5cea79f80767e73610a72d398a8462f36fb8e973ed21b318; testsSHAe60a5769a5cf4bb226b201e4e656d091171ff7f31740e164efe0f2bf28f176d7. No edits/tests/DB effects by reviewer.

Actual native failures retained in w06-linked-draft-native-full-second.log: staleassetVersion999 and deletion-admitted source reached owning CreativeAssetUnavailableError but Publishing boundary did not handle that class, producing500. New portable actualidentityRoute/withPublishingErrors reproduces500vs409,1FAIL2PASS763ms before repair.

Frozen repair adds only an import of exact CreativeAssetUnavailableError and an instanceof alternative to the existing DistributionMediaUnavailableError409CONFLICT branch. Actual owning readiness/version/access rejection remains unchanged; no grants, media policy, retention/finality, source probe or DB guard altered. The class message is a fixed safe unavailable-operation message, with no object/key/provider content. No matching by name/message/code or arbitrary asserted status.

Unknown error-shaped objects still rethrow to ordinary500 without leaking their message; the existing immutable DistributionMediaUnavailableError remains409. PortableGREEN8cases across2files2.39s includes typedboundary3 plus linked5; native focused rerun remains separate. This is correct bounded error semantics, not proof that unavailable source became usable. No swallowed DB/audit/transaction failure or new financial authority. SOURCE PASS, subject to final sourcefreeze/native/headCI gates.
