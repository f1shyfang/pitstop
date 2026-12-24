# Documentation

This documentation index was reconciled with `main` on **26 November 2026**. Individual developer references retain their own audit dates and describe repository configuration or implementation, not a fresh audit of deployed services.

## Start here

- [Project overview and quick start](../README.md)
- [Local development, environment and verification](development.md)
- [Architecture, persistence and migration reference](architecture.md)
- [Issue and project tracking](issue-tracking.md)
- [Product behavior](../apps/web/PRODUCT.md) and [visual system](../apps/web/DESIGN.md)

## Operations and integration

- [Dataset pipeline operations](dataset-pipeline-operations.md): provisioning, storage, media worker, permissions, models, recovery and isolated browser checks.
- [Brand job scheduler](../ops/brand-jobs/README.md): scheduled Brand refresh and Creative media recovery, authentication and release evidence.
- [Browser harness](../apps/web/test-harness/README.md): deterministic Identity UI checks and their limits.
- [Identity/Dataset bridge checkpoint](identity-foundation-integration.md): binding contracts, authorization and migration rationale at initial integration.
- [Social-post generation checkpoint](social-post-generation-implementation.md): implemented policy/SDK slice and remaining integration gates.
- [Performance request contracts](performance/contract-requests.md).

## Plans and evidence

`slowlane/`, `superpowers/`, `plans/`, `reviews/` and `verification/` contain planning artifacts, implementation checkpoints and dated evidence. Their test counts, branch names, worker handles, environment observations and acceptance statements describe the recorded revision. Treat them as historical evidence unless verified against the current source and environment.

Start with the [Slowlane handoff](slowlane/handoff.md) for outstanding work and the [December backlog](slowlane/backend-completion-20261211/backlog.json) for the 112 backend obligations. [Feature planning](slowlane/feature-planning/README.md) preserves the reviewed domain plans.
