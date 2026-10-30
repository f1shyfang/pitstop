#!/usr/bin/env python3
"""Reconcile this repository's issues into its GitHub Project using gh auth."""

import json
import subprocess
import sys

REPO = "f1shyfang/fastlane-proj"
OWNER = "f1shyfang"
PROJECT_NUMBER = "2"


def gh(*args):
    result = subprocess.run(
        ["gh", *args], check=True, capture_output=True, text=True
    )
    return json.loads(result.stdout) if result.stdout.strip() else None


def sync():
    project = gh("project", "view", PROJECT_NUMBER, "--owner", OWNER, "--format", "json")
    fields = gh("project", "field-list", PROJECT_NUMBER, "--owner", OWNER, "--format", "json")
    status = next(field for field in fields["fields"] if field["name"] == "Status")
    options = {option["name"]: option["id"] for option in status["options"]}
    for required in ("Todo", "Done"):
        if required not in options:
            raise ValueError(f"Project Status must contain {required!r}")

    # Both issue and project-item pagination are explicit; never truncate a backlog.
    query = """
      query($project: ID!, $endCursor: String) {
        node(id: $project) {
          ... on ProjectV2 {
            items(first: 100, after: $endCursor) {
              nodes {
                id
                content { ... on Issue { url } }
                fieldValueByName(name: "Status") {
                  ... on ProjectV2ItemFieldSingleSelectValue { name }
                }
              }
              pageInfo { hasNextPage endCursor }
            }
          }
        }
      }
    """
    pages = gh("api", "graphql", "--paginate", "--slurp", "-f", f"query={query}", "-f", f"project={project['id']}")
    existing = {}
    for page in pages:
        if page.get("errors"):
            raise ValueError(str(page["errors"]))
        for item in page["data"]["node"]["items"]["nodes"]:
            content = item.get("content") or {}
            if content.get("url"):
                existing[content["url"]] = item

    pages = gh("api", f"repos/{REPO}/issues?state=all&per_page=100", "--paginate", "--slurp")
    added = updated = 0
    for page in pages:
        for issue in page:
            if "pull_request" in issue:
                continue
            item = existing.get(issue["html_url"])
            if item is None:
                item = gh("project", "item-add", PROJECT_NUMBER, "--owner", OWNER, "--url", issue["html_url"], "--format", "json")
                added += 1
            current = (item.get("fieldValueByName") or {}).get("name")
            desired = "Done" if issue["state"] == "closed" else "Todo" if current in (None, "Done") else current
            if current != desired:
                gh("project", "item-edit", "--id", item["id"], "--project-id", project["id"], "--field-id", status["id"], "--single-select-option-id", options[desired])
                updated += 1
    print(f"Project {PROJECT_NUMBER}: {added} issues added, {updated} statuses updated.")


if __name__ == "__main__":
    try:
        sync()
    except subprocess.CalledProcessError as error:
        print(error.stderr.strip() or str(error), file=sys.stderr)
        sys.exit(1)
    except (KeyError, StopIteration, ValueError) as error:
        print(f"Project configuration error: {error}", file=sys.stderr)
        sys.exit(1)
