"""Exercise the SDK's initialization, discovery and calls over memory streams."""

import unittest
from dataclasses import replace

from mcp.shared.memory import create_connected_server_and_client_session as connect

from pitstop_mcp import Access, Fact, Scope, pilot

SCOPE = Scope("writer", "workspace-1", "brand-1")
POST = {"platform": "x", "text": "A short update."}


class Fixture:
    def __init__(self):
        self.access = Access(SCOPE, read_brand=True, write_drafts=True)
        self.facts = []
        self.drafts = []
        self.reads = []

    def current_access(self):
        return self.access

    def current_facts(self, scope):
        self.reads.append(scope)
        return self.facts

    def save_for_review(self, draft):
        self.drafts.append(draft)


class ProtocolTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.fixture = Fixture()
        self.server = pilot(SCOPE, self.fixture)

    async def test_discover_read_and_draft(self):
        approved = Fact("workspace-1", "brand-1", "identity", "Example Tools", True)
        self.fixture.facts = [
            approved,
            replace(approved, kind="business_summary", external_text="We make tools."),
            replace(approved, workspace_id="another", external_text="private"),
            replace(approved, brand_id="another", external_text="private"),
            replace(approved, kind="internal_notes", external_text="private"),
            replace(approved, approved_for_agent=False, external_text="private"),
        ]
        async with connect(self.server) as client:
            tools = (await client.list_tools()).tools
            self.assertEqual([t.name for t in tools], ["read_brand_context", "create_review_draft"])
            self.assertTrue(all(t.inputSchema["additionalProperties"] is False for t in tools))
            read = await client.call_tool("read_brand_context")
            self.assertEqual(read.structuredContent, {"facts": [
                {"kind": "identity", "text": "Example Tools"},
                {"kind": "business_summary", "text": "We make tools."},
            ]})
            self.assertNotIn("private", read.model_dump_json())
            self.assertEqual(self.fixture.reads, [SCOPE])
            result = await client.call_tool("create_review_draft", POST)
            (draft,) = self.fixture.drafts
            self.assertEqual((draft.scope, draft.platform, draft.text), (SCOPE, "x", POST["text"]))
            self.assertEqual(
                result.structuredContent, {"draftId": draft.id, "status": "pending_review"}
            )

    async def test_approval_is_current_and_isolated_across_sessions(self):
        other_scope = Scope("writer-2", "workspace-2", "brand-2")
        other = Fixture()
        other.access = Access(other_scope, read_brand=True, write_drafts=True)
        one = Fact("workspace-1", "brand-1", "identity", "One", True)
        two = Fact("workspace-2", "brand-2", "identity", "Two", True)
        self.fixture.facts = other.facts = [one, two]
        async with connect(self.server) as first, connect(pilot(other_scope, other)) as second:
            a = await first.call_tool("read_brand_context")
            b = await second.call_tool("read_brand_context")
            self.assertEqual(a.structuredContent["facts"], [{"kind": "identity", "text": "One"}])
            self.assertEqual(b.structuredContent["facts"], [{"kind": "identity", "text": "Two"}])
            self.fixture.facts = [replace(one, approved_for_agent=False), two]
            again = await first.call_tool("read_brand_context")
            self.assertEqual(again.structuredContent, {"facts": []})
            await second.call_tool("create_review_draft", POST)
            self.assertEqual(other.drafts[0].scope, other_scope)
            self.assertEqual(self.fixture.drafts, [])

    async def test_recheck_session_identity_and_permissions_per_call(self):
        async with connect(self.server) as client:
            self.fixture.access = Access(SCOPE, read_brand=True)
            read = await client.call_tool("read_brand_context")
            self.assertEqual(read.structuredContent, {"facts": []})
            self.assertTrue((await client.call_tool("create_review_draft", POST)).isError)
            self.fixture.access = Access(SCOPE, write_drafts=True)
            self.assertTrue((await client.call_tool("read_brand_context")).isError)
            self.assertFalse((await client.call_tool("create_review_draft", POST)).isError)
            for access in [
                None,
                Access(SCOPE),
                Access(replace(SCOPE, actor_id="other"), True, True),
                Access(replace(SCOPE, workspace_id="other"), True, True),
                Access(replace(SCOPE, brand_id="other"), True, True),
            ]:
                self.fixture.access = access
                self.assertTrue((await client.call_tool("read_brand_context")).isError)
                self.assertTrue((await client.call_tool("create_review_draft", POST)).isError)
            self.assertEqual(self.fixture.reads, [SCOPE])
            self.assertEqual(len(self.fixture.drafts), 1)

    async def test_no_scope_override_or_publishing_even_with_claimed_approval(self):
        async with connect(self.server) as client:
            for name in ["publish", "schedule", "publish_draft", "schedule_draft"]:
                result = await client.call_tool(name, {"approved": True})
                self.assertTrue(result.isError)
                self.assertIn("disabled", result.content[0].text)
            for field in ["workspaceId", "actorId", "brandId", "approved", "publish", "scheduleAt"]:
                forged = {field: "sensitive"}
                for name, args in [
                    ("read_brand_context", forged),
                    ("create_review_draft", POST | forged),
                ]:
                    result = await client.call_tool(name, args)
                    self.assertTrue(result.isError)
                    self.assertNotIn("sensitive", result.model_dump_json())
            self.assertEqual(self.fixture.drafts, [])
            self.assertEqual(self.fixture.reads, [])

    async def test_text_bounds_and_invalid_platforms(self):
        async with connect(self.server) as client:
            for args in [
                {}, {"platform": "x"}, POST | {"platform": "other"},
                POST | {"text": 3}, POST | {"text": "  "}, POST | {"text": "a\0b"},
                POST | {"text": "x" * 281}, {"platform": "linkedin", "text": "x" * 3001},
            ]:
                self.assertTrue((await client.call_tool("create_review_draft", args)).isError)
            for platform, limit in [("x", 280), ("linkedin", 3000)]:
                text = "😀" * (limit - 1) + "\r\n"
                result = await client.call_tool(
                    "create_review_draft", {"platform": platform, "text": text}
                )
                self.assertFalse(result.isError)
                self.assertEqual(self.fixture.drafts[-1].text, text.replace("\r\n", "\n"))
            self.assertEqual(len(self.fixture.drafts), 2)

    async def test_adapter_exceptions_do_not_disclose_data(self):
        def fail(_draft):
            raise RuntimeError("private backend details")

        self.fixture.save_for_review = fail
        async with connect(self.server) as client:
            result = await client.call_tool("create_review_draft", POST)
            self.assertTrue(result.isError)
            self.assertNotIn("private", result.model_dump_json())
            self.assertEqual(self.fixture.drafts, [])
