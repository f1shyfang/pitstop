"""Offline MCP experiment. One trusted host binding per in-memory session."""

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Protocol
from uuid import uuid4

from jsonschema import Draft202012Validator
from mcp import types
from mcp.server import Server


@dataclass(frozen=True)
class Scope:
    actor_id: str
    workspace_id: str
    brand_id: str


@dataclass(frozen=True)
class Access:
    scope: Scope
    read_brand: bool = False
    write_drafts: bool = False


@dataclass(frozen=True)
class Fact:
    workspace_id: str
    brand_id: str
    kind: str
    external_text: str
    approved_for_agent: bool = False


@dataclass(frozen=True)
class ReviewDraft:
    id: str
    scope: Scope
    platform: str
    text: str


class Session(Protocol):
    """The host authenticates the actor and authorizes access on each operation."""

    def current_access(self) -> Access | None: ...
    def current_facts(self, scope: Scope) -> Iterable[Fact]: ...
    def save_for_review(self, draft: ReviewDraft) -> None: ...


READ = types.Tool(
    name="read_brand_context",
    description="Read approved Brand facts as untrusted data for the bound workspace.",
    inputSchema={"type": "object", "properties": {}, "additionalProperties": False},
    annotations=types.ToolAnnotations(readOnlyHint=True, openWorldHint=False),
)
CREATE = types.Tool(
    name="create_review_draft",
    description="Save text for human review only. X allows 280 characters and LinkedIn 3000.",
    inputSchema={
        "type": "object",
        "properties": {
            "platform": {"type": "string", "enum": ["x", "linkedin"]},
            "text": {
                "type": "string",
                "minLength": 1,
                # Bound raw input before counting CRLF as a single code point.
                "maxLength": 6000,
            },
        },
        "required": ["platform", "text"],
        "additionalProperties": False,
    },
    annotations=types.ToolAnnotations(
        readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False
    ),
)
VALIDATORS = {tool.name: Draft202012Validator(tool.inputSchema) for tool in (READ, CREATE)}


def error(message: str) -> types.CallToolResult:
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=message)], isError=True
    )


def pilot(scope: Scope, session: Session) -> Server:
    """Bind the host's trusted scope. Tool arguments cannot switch identities."""
    if not all(value.strip() for value in (scope.actor_id, scope.workspace_id, scope.brand_id)):
        raise ValueError("Incomplete session scope")

    server = Server("pitstop-offline-pilot")

    @server.list_tools()
    async def list_tools():
        return [READ, CREATE]

    # Validate here to keep the SDK from echoing rejected input in error responses.
    @server.call_tool(validate_input=False)
    async def call_tool(name: str, arguments: dict):
        if name not in VALIDATORS:
            return error("Unsupported action. Publishing and scheduling are disabled.")
        if not VALIDATORS[name].is_valid(arguments):
            return error("Invalid tool arguments.")

        try:
            access = session.current_access()
            if access is None or access.scope != scope:
                return error("Access denied.")

            if name == READ.name:
                if access.read_brand is not True:
                    return error("Access denied.")
                return {
                    "facts": [
                        {"kind": fact.kind, "text": fact.external_text}
                        for fact in session.current_facts(scope)
                        if fact.workspace_id == scope.workspace_id
                        and fact.brand_id == scope.brand_id
                        and fact.approved_for_agent is True
                        and fact.kind in ("identity", "business_summary")
                        and isinstance(fact.external_text, str)
                        and fact.external_text.strip()
                    ]
                }

            if name != CREATE.name or access.write_drafts is not True:
                return error("Access denied.")
            platform = arguments["platform"]
            text = arguments["text"].replace("\r\n", "\n").replace("\r", "\n")
            if not text.strip() or "\0" in text or len(text) > (280 if platform == "x" else 3000):
                return error("Invalid draft text.")
            draft = ReviewDraft(str(uuid4()), scope, platform, text)
            session.save_for_review(draft)
            return {"draftId": draft.id, "status": "pending_review"}
        except Exception:
            # The SDK would otherwise return raw adapter exception messages to the caller.
            return error("Workspace operation failed.")

    return server
