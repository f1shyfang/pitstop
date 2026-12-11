# Owner authorization and replay for Relay policy

Only the current workspace owner can change a Relay policy. The mounted HTTP guard and the mutation transaction both check owner authority. Members can still view policy settings. An exact owner replay returns the original response without writing a second audit event.

Before repair the mounted route let a member change a disabled policy and recorded a new receipt and audit. A second regression exposed a duplicate owner replay audit after repairing authorization. The final mounted suite passed five cases covering member read and denied write, owner replay, stale policy version, changed intent under the same request key, owner transfer, outsider access and unavailable enablement. The suite verified the original row, receipt and audit plus zero Relay requests or Billing outbox effects for denied actions. The focused HTTP and Settings suites passed 22 cases.

The mounted route tests use real SQL with a controlled Clerk boundary. The policy enable gate remains unavailable. This proof covers policy authorization and replay. Automated account admission and scheduling require separate verification.
