# Source and access ledger

Inspected 26 October 2026 in a fresh clone of https://github.com/f1shyfang/fastlane-proj.

| Source | Exact commit | Use |
|---|---|---|
| Published UI main | 61486fb99e470f2a72a39458cdc6be040989d7d4 | Source UI/PRODUCT/AGENTS; localStorage/fixture behavior, no Planning backend |
| Published default MichaelF/copy-webapp-template | eaae7b4b8094db91cfeb40950d5f0081ae82d206 | Repository default is old template, lacks requested program files |
| Published MichaelF/slowlane-recovery-integration | a5c241ceba6356bc995dfdf9f15e3477ca0f8390 | New planning branch base and inspected integrated code, UI, program/contracts/recovery |
| Published MichaelF/slowlane-planning | fc38df12f8e94416da28f250dd8c30e0ff82cdc0 | Recovery handoff pin; not merged |
| Planning runtime stated/verified by durable recovery audit | 4beeec16f079be8192dae406afc4a1ef4df40449 | Narrow reviewed source delta, not executed current acceptance |

Branch created: MichaelF/planning-artifacts-20261026. Only new item-specific documentation is authorized. Source-based UI inspection; no browser run, migration, build or provider call. Existing AGENTS: apps/web/AGENTS.md (root file absent). Existing implementation/review documents retained unchanged. No implementation lane branch reused.

Access: GitHub connector metadata and program reads succeeded; git clone succeeded. Initial fetch_file calls without explicit ref returned404 for requested program files because they are absent on default branch; recovery ref supplied them. The user/coordinator confirms this current chat is the dedicated cloud executor for this item. No replacement chat is required or created. Independent collaboration subagents are available and used; their actual handles and review contents are recorded in reviews/. No backend model/effort telemetry is claimed.
