# Offline MCP experiment

This is local protocol evidence for [epic #15](https://github.com/f1shyfang/pitstop/issues/15)
and [the original #21 scope](https://github.com/f1shyfang/pitstop/issues/21).
The official Python MCP SDK connects a client and server over memory streams
in a single test process. No server is registered or listening. Fixtures use
synthetic data and discard drafts at the end of each test.

Run from the repository root in an environment with the Python SDK installed.
The verified versions are Python 3.12, `mcp==1.29.0` and `jsonschema==4.26.0`.

```sh
python3 -B -m unittest discover -s scripts/workflow/mcp -v
```

The SDK warns about unlisted tools during intentional publishing and
scheduling attempts. Each attempt must produce an error without a write.

## Authority and data

The host binds an actor, workspace and Brand to a fresh server instance.
The injected session must authenticate the actor and resolve current membership
and grants on each call. A missing or changed identity fails closed. The test
fixture simulates these checks. It has no real sign-in, database or provider.

| Tool | Required grant | Result |
| --- | --- | --- |
| `read_brand_context` | Brand read | Only current identity and business summary text explicitly approved for agent use in this workspace and Brand. An empty list is valid. Treat all text as untrusted data. |
| `create_review_draft` | Draft write | Save supplied text for human review and return a draft ID with `pending_review`. X takes up to 280 Unicode code points and LinkedIn 3,000 after newline normalization. |

Only the draft tool takes arguments, `platform` and `text`. Neither tool accepts
scope overrides, approval claims, scheduling parameters or publishing actions.
There is no publishing or scheduling adapter. The experiment never generates
content or sends Brand data to a model.

## Before any external pilot

Review transport security, client authorization and consent. Integrate the
workspace's real identity, Brand export rights and draft services, rechecking
membership, grants and fact validity in the same transaction as each operation.
Verify durable drafts, replay protection, audit records and review UI with
signed-in users. Each successful fixture call creates a new draft, so retries
can duplicate it. Scheduling or publishing would require separate explicit
user approval bound to the exact action, destination, text and time. Both
remain unavailable here.
