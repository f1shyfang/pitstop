# Preserved source review — metadata draft8fc

Independent GPT-6.1 Sol / medium review of8fc341a5e201aad3605968d10045a4e1b94b5ea8 against5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98: **FAIL / NEEDS WORK; no native readiness or metadata acceptance.** The subsequent boundedaedd35a49fa60504a95c69b43190c42dfbadb149 is unreviewed and must not inherit a PASS.

Verified original findings:

1. P1 source-snapshot.ts127–146: unchanged files can falsely imply source-noop PASS after Kit catches serialization errors and exits0. Require positive successful comparison evidence; reject captured errors.
2. P1 registered.ts38–79,146,218: admission checked journal/SQL hashes and only table/enum identities, omitting snapshots, inherited integrity, UUID chain and object-by-object catalog parity. Commands must remain blocked until real admission exists.
3. P1 history.ts132–146 / manifest.ts81–94: copying only0–2 then requiring all13 SQL files deterministically fails on0003. Validate seeded prefix separately from frozen full source.
4. P1 pull.ts67–71,127–130,171–177 and generate.ts159–165,206: hardcoded output dirs disagree with actual run-specific paths. Derive tool inputs/outputs from validated actual paths.
5. P1 generate.ts155–158,227–228: passing0003_brand to Kit --name doubles the index; use suffixbrand. Actual installed Kit prefixes the index.
6. P1 catalog.ts13–37 / registered.ts222: canonical and registered catalogs necessarily differ on migrator infrastructure, and the owned migrator sequence was inconsistently included. Exclude only exact validated infrastructure and prove its ownership separately.
7. P2 registered.ts181–198: fixed wx config filename prevents subsequent upgrades with EEXIST. Use run/mode-specific config paths.
8. P2 cli.ts112–118 / replay.ts38,87: combined replay/pull preflight checks missing pull grant only after first SQL mutation. Preflight both modes before mutation.

Original pure suite9/9 passed but did not cover those orchestration faults. Reviewer performed no DB, CLI pull/generate/migrate, browser or native execution, no source/env/grant reads or writes beyond source inspection. Narrow root .gitignore.work rule was accepted.

## Bounded follow-up report (not independent approval)

Author checkpointaedd reports15 pure tests/Biome/input-hash checks PASS, registered commands disabled pending parity/behavior/failure gates, fixes for the other listed mechanics and no canonical SQL/meta changes. Full standalone tsc still lacks generated RouteContext definitions in26 existing routes. File-only CLI smoke FAILED on interactive TTY/drop prompts and emitted no new migration or receipt. No DB/pull/replay/migration/native execution occurred. Re-review exact8fc→aedd before a narrowly granted trial; keep metadata acceptance blocked.
