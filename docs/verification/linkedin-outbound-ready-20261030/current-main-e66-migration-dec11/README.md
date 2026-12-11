# Current main media-deletion integration — 11 December 2026

Main `e66d7a9f3cadbb7aa95d9ef9d739a8b31b794bf1` adds retention-aware generated-media deletion. Its 32-entry journal prefix, 64 registered SQL/snapshot files and backlog remain exact. Outbound appends `0046_linkedin_outbound`, index 32, snapshot 0032. Its SQL bytes are unchanged. The real Drizzle snapshot retains all 241 main tables and adds 20 outbound tables.

Native proofs pass a fresh 33-entry install, populated 32-to-33 upgrade, seed preservation, unchanged reruns, current catalog parity and all 33 historical prefix profiles with zero semantic differences or failed statements. Guarded generation is a no-op. Tests: 369 outbound pass with one explicit live opt-in skip; 40 research pass; 57 Creative deletion/shared-worker tests pass; TypeScript and scoped lint pass. The dedicated owned loopback PostgreSQL cluster on 55427 was stopped after verifying no other clients; database files remain preserved. The live model evaluation on 55426 was untouched.

Shared-seam review and actual native tests verify that incoming retention logic targets generated media and its authorities, while outbound text jobs and their credit path remain separate. Provider, guard, reviewer and release-identity source remain byte-identical to frozen model-evaluation source `a9f8019a`. This native evidence does not replace full model acceptance.
