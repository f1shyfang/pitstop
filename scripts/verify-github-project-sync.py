#!/usr/bin/env python3
"""Offline behavior checks for sync-github-project.py using a fake gh CLI.

Usage: python3 scripts/verify-github-project-sync.py --script-path /path/to/sync-github-project.py
The target module is imported directly; subprocess.run is monkeypatched before
sync() executes. No gh process, GitHub API, or network is invoked.
"""
from __future__ import annotations

import argparse
import contextlib
import importlib.util
import json
import subprocess
import sys
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
from typing import Any

REPO = "f1shyfang/fastlane-proj"


def project_item(item_id: str, number: int, status: str | None) -> dict[str, Any]:
    return {
        "id": item_id,
        "content": {"url": f"https://github.com/{REPO}/issues/{number}"},
        "fieldValueByName": None if status is None else {"name": status},
    }


def issue(number: int, state: str = "open", *, pull: bool = False) -> dict[str, Any]:
    route = "pull" if pull else "issues"
    value: dict[str, Any] = {
        "html_url": f"https://github.com/{REPO}/{route}/{number}",
        "state": state,
    }
    if pull:
        value["pull_request"] = {"url": f"https://api.github.com/repos/{REPO}/pulls/{number}"}
    return value


class GhMock:
    """Return deterministic gh JSON and record every attempted command."""

    def __init__(self, case: str):
        self.case = case
        self.calls: list[list[str]] = []

    @staticmethod
    def result(value: Any) -> SimpleNamespace:
        return SimpleNamespace(stdout=json.dumps(value), stderr="", returncode=0)

    def __call__(self, argv: list[str], **kwargs: Any) -> SimpleNamespace:
        self.calls.append(argv)
        assert argv and argv[0] == "gh", f"unexpected subprocess command: {argv!r}"
        args = argv[1:]

        if args[:2] == ["project", "view"]:
            return self.result({"id": "PVT_MOCK_PROJECT"})

        if args[:2] == ["project", "field-list"]:
            if self.case == "missing-status":
                return self.result({"fields": [{"name": "Priority", "id": "PRIORITY"}]})
            status_options = [{"name": "Todo", "id": "TODO"}, {"name": "In Progress", "id": "IN_PROGRESS"}]
            if self.case != "missing-done":
                status_options.append({"name": "Done", "id": "DONE"})
            return self.result({"fields": [{"name": "Status", "id": "STATUS", "options": status_options}]})

        if args[:2] == ["api", "graphql"]:
            assert "--paginate" in args and "--slurp" in args, "project scan must paginate and slurp"
            if self.case == "api-error":
                return self.result([{"errors": [{"message": "mock GraphQL failure"}]}])
            # Simulate the two JSON response pages produced by gh --paginate --slurp.
            return self.result([
                {"data": {"node": {"items": {"nodes": [
                    project_item("ITEM-1", 1, "Done"),
                    project_item("ITEM-2", 2, "In Progress"),
                ]}}}},
                {"data": {"node": {"items": {"nodes": [
                    project_item("ITEM-3", 3, "Todo"),
                ]}}}},
            ])

        if args[:2] == ["api", f"repos/{REPO}/issues?state=all&per_page=100"]:
            assert "--paginate" in args and "--slurp" in args, "issue scan must paginate and slurp"
            # Two issue response pages and a PR that must never be added.
            return self.result([
                [issue(1, "open"), issue(2, "open"), issue(3, "closed"), issue(90, pull=True)],
                [issue(4, "closed"), issue(5, "open")],
            ])

        if args[:2] == ["project", "item-add"]:
            assert self.case == "success", f"unexpected write in {self.case}: {argv!r}"
            return self.result({"id": "ITEM-NEW"})

        if args[:2] == ["project", "item-edit"]:
            assert self.case == "success", f"unexpected write in {self.case}: {argv!r}"
            return self.result({})

        raise AssertionError(f"unhandled gh command: {argv!r}")

    def writes(self) -> list[list[str]]:
        return [call for call in self.calls if call[1:3] in (["project", "item-add"], ["project", "item-edit"])]


def load_script(path: Path) -> Any:
    spec = importlib.util.spec_from_file_location("target_sync_github_project", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"could not import target script: {path}")
    module = importlib.util.module_from_spec(spec)
    old_run = subprocess.run

    def import_guard(argv: list[str], **kwargs: Any) -> None:
        raise AssertionError(f"target tried to run a subprocess while importing: {argv!r}")

    subprocess.run = import_guard
    try:
        spec.loader.exec_module(module)
    finally:
        subprocess.run = old_run
    return module


def run_case(module: Any, case: str, expected_error: type[BaseException] | None = None) -> tuple[GhMock, str]:
    fake = GhMock(case)
    old_run = subprocess.run
    subprocess.run = fake  # target gh() calls this shared stdlib module.
    output = StringIO()
    try:
        with contextlib.redirect_stdout(output):
            if expected_error is None:
                module.sync()
            else:
                try:
                    module.sync()
                except expected_error:
                    pass
                else:
                    raise AssertionError(f"{case}: expected {expected_error.__name__}")
    finally:
        subprocess.run = old_run
    return fake, output.getvalue()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--script-path", required=True, type=Path, help="actual sync-github-project.py")
    args = parser.parse_args()
    target = args.script_path.resolve()
    if not target.is_file():
        parser.error(f"script path does not exist: {target}")
    module = load_script(target)

    fake, output = run_case(module, "success")
    adds = [call for call in fake.writes() if call[1:3] == ["project", "item-add"]]
    edits = [call for call in fake.writes() if call[1:3] == ["project", "item-edit"]]
    assert len(adds) == 2, adds
    assert len(edits) == 4, edits
    assert [call[-1] for call in edits] == ["TODO", "DONE", "DONE", "TODO"], edits
    assert all("/pull/90" not in str(call) for call in adds), adds
    assert "2 issues added, 4 statuses updated" in output, output
    print("PASS: paginated project/issues; reopen Done→Todo; preserve In Progress; closed→Done; add missing issues; skip PR")

    for case, error in (("api-error", ValueError), ("missing-status", StopIteration), ("missing-done", ValueError)):
        fake, _ = run_case(module, case, error)
        assert not fake.writes(), (case, fake.writes())
        print(f"PASS: {case} raises {error.__name__} before any project write")

    print("PASS: all subprocess calls were intercepted; no real gh process/network/API write was possible")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (AssertionError, RuntimeError) as error:
        print(f"FAIL: {error}", file=sys.stderr)
        raise SystemExit(1)
