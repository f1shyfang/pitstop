# Repaired signout broader run: storage setup failure retained

Source290cd3a1,1,504unchanged app/package inputs. Lint/typecheck and independently invoked build pass. Complete recursive tests with2workers pass88package and2,598web cases, with687gated skips and7todo. One unchanged generated-output PGlite case fails with40001 in sequential preload hold100, before its two-hold concurrency section. The original SQL guard rejects a changed identity/CAS version or backward updated_at. Clock regression is a hypothesis under investigation, not yet a proven cause or product fix. An isolated exact case passes1with13filtered; that does not erase the whole-run failure. Actual native storage-cap concurrency is separately required.

The two mounted signout cases now pass with their original safety assertions preserved and a route-specific readonly Pilot stub. Between the passing mounted Pilot browser sourceff6e4507 and this quality source, the only app/package change is that test-only adapter; the production UI and API are unchanged. Exact comparison is retained.

This remains a failed broad test command. No green full-suite acceptance is claimed. HostedCI and earlier setup/fixture failures remain separately preserved.
