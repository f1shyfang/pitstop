#!/usr/bin/env python3
"""Plan by default. Verify committed worktrees, optionally invoking a trusted worker."""
import argparse
import concurrent.futures as futures
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SQL = "apps/web/drizzle/*.sql"
JOURNAL = "apps/web/drizzle/meta/_journal.json"
LOCKS = {SQL: "E", JOURNAL: "E", "pnpm-lock.yaml": "F",
         "apps/web/src/modules/creative/social-posts/domain/contracts.ts": "F"}
WAVES = {"A": 0, "freeze": 0, **dict.fromkeys("BCH", 1),
         **dict.fromkeys("DEFI", 2), "G": 3, "J": 3}
TSC = "pnpm --dir apps/web exec tsc --noEmit --incremental false"
URL = r"https://github\.com/f1shyfang/pitstop/pull/[1-9][0-9]*"


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(obj, indent=2, sort_keys=True) + "\n")
    temp.replace(path)


def validate(manifest):
    require(re.fullmatch("[a-f0-9]{40}", manifest["baseline"]), "pin the baseline")
    require(manifest["locks"] == LOCKS, "reserved file locks changed")
    nodes = {n["id"]: n for n in manifest["nodes"]}
    require(len(manifest["nodes"]) == len(nodes) and nodes.keys() == WAVES.keys(),
            "expected one node per pickup item and freeze")
    owners, branches = {}, set()
    for i, n in nodes.items():
        require(n["wave"] == WAVES[i] and n["artifact_path"] == i + ".json", f"{i}: wave/path")
        branch = n["branch"]
        require(re.fullmatch(r"MichaelF/[a-z0-9-]+", branch) and branch not in branches,
                f"{i}: unsafe or duplicate branch")
        branches.add(branch)
        for key in ("model_hint", "reasoning_effort", "goal", "verify_cmd"):
            require(isinstance(n[key], str) and n[key].strip(), f"{i}: missing {key}")
        deps = n["depends_on"]
        required = {"A": set(), "freeze": {"A"}, "J": set("DEF")}.get(i, {"freeze"})
        require(isinstance(deps, list) and len(set(deps)) == len(deps)
                and required <= set(deps) and all(d in nodes and WAVES[d] <= WAVES[i] for d in deps),
                f"{i}: invalid dependencies")
        if i == "A":
            require(not deps and not n["owned_paths"], "A is read-only")
        if n["wave"] == 0:
            require(manifest["baseline"] in n["verify_cmd"] and n["head"] in n["verify_cmd"],
                    "Wave 0 verification must match pinned commits")
            require(re.fullmatch(URL, n["pr_url"]), "missing Wave 0 PR")
            require(re.fullmatch("[0-9a-f]{40}", n["head"]), "missing pinned head")
        elif i != "C":
            commands = n["verify_cmd"].split(" && ")
            require(TSC in commands and any(c.startswith("pnpm --dir apps/web exec vitest run ")
                                            for c in commands), f"{i}: verification missing")
        require(isinstance(n["owned_paths"], list) and isinstance(n["forbidden_paths"], list),
                f"{i}: invalid path lists")
        for path in n["owned_paths"] + n["forbidden_paths"]:
            require(path == SQL or (re.fullmatch(r"[A-Za-z0-9_./-]+", path)
                    and not set(path.split("/")).intersection({"", ".", "..", ".git"})),
                    f"{i}: paths must be literal, normalized files")
        for path in n["owned_paths"]:
            require(path not in owners and path not in n["forbidden_paths"]
                    and (not path.startswith("apps/web/drizzle/") or path in (SQL, JOURNAL)),
                    f"{i}: conflicting ownership of {path}")
            owners[path] = i
        for path, owner in LOCKS.items():
            require(path in n["owned_paths" if i == owner else "forbidden_paths"],
                    f"{i}: incorrect lock for {path}")
    pending = set(nodes)
    while pending:
        ready = {i for i in pending if pending.isdisjoint(nodes[i]["depends_on"])}
        require(ready, "dependency cycle")
        pending -= ready
    return nodes


def git(cwd, *args):
    result = subprocess.run(["git", *args], cwd=cwd, text=True, capture_output=True)
    require(result.returncode == 0, result.stderr.strip() or f"git {args[0]} failed")
    return result.stdout.rstrip("\n")


def check_paths(node, files):
    for path in files:
        key = SQL if re.fullmatch(r"apps/web/drizzle/[0-9]{4}_[\w-]+\.sql", path) else path
        require(key in node["owned_paths"] and key not in node["forbidden_paths"]
                and path not in node["forbidden_paths"], f"unowned change: {path}")


def check_content(cwd, node, base, head, files):
    def read(ref, path):
        return json.loads(git(cwd, "show", f"{ref}:{path}"))

    if node["id"] == "freeze":
        spec = git(cwd, "show", f"{head}:docs/social-post-ports.md")
        for key in ("brand_confirmed_purposes", "creative_text_runner", "billing_social_actions"):
            require(f"{key}: Probe" in spec, f"missing contract probe: {key}")
    if node["id"] == "C":
        path = node["owned_paths"][0]
        before, after = read(base, path), read(head, path)
        require(after["full_plan_criterion_scope"] == before["full_plan_criterion_scope"]
                and len(after["obligations"]) == 112
                and [(r["id"], r["criterion_refs"]) for r in after["obligations"]] ==
                    [(r["id"], r["criterion_refs"]) for r in before["obligations"]],
                "preserve obligation IDs and criterion mapping")
    if node["id"] == "E":
        sql = sorted(p for p in files if p.endswith(".sql"))
        if sql or JOURNAL in files:
            old, new = read(base, JOURNAL)["entries"], read(head, JOURNAL)["entries"]
            added = new[len(old):]
            require(sql and new[:len(old)] == old and
                    [f"apps/web/drizzle/{e['tag']}.sql" for e in added] == sql and
                    all(int(e["tag"][:4]) > int(old[-1]["tag"][:4]) and
                        e["idx"] == len(old) + j for j, e in enumerate(added)) and
                    not git(cwd, "ls-tree", "--name-only", base, "--", *sql),
                    "only append new numbered migrations with matching journal entries")


def prerequisites(i, args):
    if i in ("F", "G"):
        url = urlsplit(os.getenv("TEST_DATABASE_URL", ""))
        require(url.scheme in ("postgres", "postgresql")
                and url.hostname in {"localhost", "127.0.0.1", "::1"}
                and re.fullmatch(r"/(slowlane_test_[a-zA-Z0-9_]+|billing_test|slowlane_backend_20261025)", url.path),
                "missing or unsafe isolated TEST_DATABASE_URL")
        database = (url.hostname, url.port, url.path)
        if i == "F":
            return digest(database)
    if i == "G":
        require(args.fixtures, "missing approved Meta fixture evidence")
        evidence = json.loads(args.fixtures.read_text())
        require(isinstance(evidence, dict), "expected Meta evidence object")
        for key in ("native_identity", "vault_keyring", "meta_protocol", "confidential_flow"):
            require(isinstance(evidence.get(key), str) and evidence[key].strip(),
                    f"missing fixture evidence for {key}")
        return digest([database, evidence])
    return None


def check_native(i, data):
    cases = [case for suite in data["testResults"] if ".postgres.integration." in suite["name"]
             for case in suite["assertionResults"]]
    if i == "G":
        cases = [c for c in cases if "Advertising Meta native acceptance" in c["fullName"]]
    require(len({c["fullName"] for c in cases}) >= (7 if i == "G" else 1)
            and all(c["status"] == "passed" for c in cases), "incomplete native coverage")


def integration_base(deps):
    main = git(ROOT, "rev-parse", "origin/main")
    for i in "DEF":
        proof = deps[i]
        require(proof["status"] == "verified" and any(
            path.endswith(".ts") and ".test." not in path for path in proof["touched_files"]
        ), f"{i}: missing verified implementation")
        # Also covers squash merges. Reject later drift until reverified.
        require(not git(ROOT, "diff", "--name-only", proof["head"], main, "--",
                        *proof["touched_files"]), f"{i}: verified files missing or changed on origin/main")
    return main


def cached(path, expected):
    try:
        data = json.loads(path.read_text())
        checksum = data.pop("artifact_hash")
        if (data["status"] == "verified" and not data["blockers"]
                and (data["pr_url"] is None or re.fullmatch(URL, data["pr_url"]))
                and isinstance(data["verify_output"], str) and data["verify_output"]
                and digest(data) == checksum
                and all(data[k] == v for k, v in expected.items())):
            return dict(data, artifact_hash=checksum)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        pass
    return None


def run_node(n, deps, args):
    i = n["id"]
    base = args.baseline
    result = dict(id=i, branch=n["branch"], pr_url=args.prs.get(i, n.get("pr_url")),
                  touched_files=[], verify_output="", blockers=[], status="blocked", input_hash=None)
    blocked = [d for d in deps if deps[d]["status"] != "verified"]
    if blocked:
        return dict(result, blockers=["waiting for " + ", ".join(blocked)])
    try:
        fixture = prerequisites(i, args)
        if i == "J":
            base = integration_base(deps)
        pinned = n["wave"] == 0
        cwd = ROOT if pinned else (args.trees / i).resolve()
        require(cwd.is_dir(), f"missing worktree {cwd}")
        inputs = [n, base, {d: r["artifact_hash"] for d, r in deps.items()}, fixture]

        def snapshot():
            if pinned:
                head = git(cwd, "rev-parse", "--verify", n["head"] + "^{commit}")
            else:
                require(git(cwd, "rev-parse", "--show-toplevel") == str(cwd)
                        and git(cwd, "branch", "--show-current") == n["branch"],
                        f"expected isolated {n['branch']} worktree")
                require(not git(cwd, "status", "--porcelain"), "commit or isolate dirty worktree")
                head = git(cwd, "rev-parse", "HEAD")
            if i != "A":
                git(cwd, "merge-base", "--is-ancestor", base, head)
                paths = git(cwd, "diff", "--no-renames", "--name-only", "-z", base, head)
                result["touched_files"] = paths.split("\0")[:-1]
                check_paths(n, result["touched_files"])
            result.update(head=head, base=base, input_hash=digest([inputs, head]))
            return args.state / i / result["input_hash"] / n["artifact_path"]

        path = snapshot()
        match = {k: result[k] for k in ("id", "branch", "head", "base", "touched_files", "input_hash")}
        hit = cached(path, match)
        if hit:
            if result["pr_url"] and result["pr_url"] != hit["pr_url"]:
                hit["pr_url"] = result["pr_url"]
                del hit["artifact_hash"]
                hit["artifact_hash"] = digest(hit)
                write(path, hit)
            return hit
        if not pinned and args.worker:
            proc = subprocess.run([args.worker], cwd=cwd, text=True, input=json.dumps(
                dict(node=n, dependencies=deps, input_hash=result["input_hash"], base=base)))
            require(proc.returncode == 0, f"worker exited {proc.returncode}")
            path = snapshot()
        require(i == "A" or result["touched_files"], "no committed track changes")
        check_content(cwd, n, base, result["head"], result["touched_files"])
        result["status"] = "failed"
        for cmd in n["verify_cmd"].split(" && "):
            argv = shlex.split(cmd)
            native = i in ("G", "F") and "vitest" in argv
            args.state.mkdir(parents=True, exist_ok=True)
            with TemporaryDirectory(dir=args.state.resolve()) as tmp:
                report = Path(tmp) / "vitest.json"
                if native:
                    argv.extend(["--reporter=json", f"--outputFile={report}"])
                proc = subprocess.run(argv, cwd=cwd, text=True, capture_output=True)
                raw_report = report.read_text() if report.exists() else ""
            output = proc.stdout + proc.stderr
            for key in ("TEST_DATABASE_URL", "DATABASE_URL", "DATABASE_URL_UNPOOLED"):
                if os.getenv(key):
                    output = output.replace(os.environ[key], "[redacted]")
            result["verify_output"] += f"$ {cmd} (exit {proc.returncode})\n" + output[-6000:]
            require(proc.returncode == 0, "verification failed")
            if i == "A":
                require(proc.stdout.strip() == n["expected_tree"], "merge tree changed")
            if native:
                data = json.loads(raw_report)
                check_native(i, data)
                result["verify_output"] += f"Passed {data['numPassedTests']} tests including native cases.\n"
        require(snapshot() == path, "verification changed revision")
        result["status"] = "verified"
    except (ValueError, KeyError, TypeError, OSError, IndexError) as exc:
        result["blockers"] = [str(exc)]
    result["artifact_hash"] = digest(result)
    if result["input_hash"]:
        write(args.state / i / result["input_hash"] / n["artifact_path"], result)
    return result


def schedule(nodes, jobs, execute):
    pending, running, done = set(nodes), {}, {}
    with futures.ThreadPoolExecutor(max_workers=jobs) as pool:
        while pending or running:
            for i, n in nodes.items():
                if i in pending and done.keys() >= set(n["depends_on"]):
                    pending.remove(i)
                    deps = {d: done[d] for d in n["depends_on"]}
                    running[pool.submit(execute, n, deps)] = i
            require(running, "unsatisfied dependency")
            for task in futures.wait(running, return_when=futures.FIRST_COMPLETED).done:
                done[running.pop(task)] = task.result()
    return done


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=HERE / "manifest.json")
    parser.add_argument("--run", action="store_true")
    parser.add_argument("--through", type=int, choices=range(4), default=0)
    parser.add_argument("--jobs", type=int, default=2)
    parser.add_argument("--trees", type=Path, default=ROOT.parent / "pitstop-tracks")
    parser.add_argument("--state", type=Path, default=ROOT.parent / "pitstop-state")
    parser.add_argument("--worker", type=Path, help="trusted executable reading JSON from stdin")
    parser.add_argument("--fixtures", type=Path)
    parser.add_argument("--pr", action="append", default=[], help="ID=https://github.com/.../pull/N")
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text())
    nodes = validate(manifest)
    args.baseline = manifest["baseline"]
    require(args.jobs > 0, "use at least one job")
    args.prs = dict(p.split("=", 1) for p in args.pr)
    require(all(i in nodes and re.fullmatch(URL, url) for i, url in args.prs.items()), "invalid PR")
    if not args.run:
        for i, n in nodes.items():
            print(n["wave"], i, n["branch"], "after", ", ".join(n["depends_on"]) or "start")
        return 0
    if args.worker:
        args.worker = args.worker.resolve(strict=True)
    selected = {i: n for i, n in nodes.items() if n["wave"] <= args.through}
    done = schedule(selected, args.jobs, lambda n, deps: run_node(n, deps, args))
    write(args.state / "report.json", done)
    for i, r in done.items():
        print(i, r["status"], *r["blockers"])
    return int(any(r["status"] != "verified" for r in done.values()))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"workflow error: {error}")
