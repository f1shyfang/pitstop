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
SNAPSHOT = "apps/web/drizzle/meta/0048_snapshot.json"
SOCIAL_CONTRACT = "apps/web/src/modules/creative/social-posts/domain/contracts.ts"
LOCKS = {SQL: "E", JOURNAL: "E", SNAPSHOT: "E", "pnpm-lock.yaml": "F",
         SOCIAL_CONTRACT: "F"}
WAVES = {"0": 0, **dict.fromkeys("ABCDEFGH", 1)}
TSC = "pnpm --filter web exec tsc --noEmit --incremental false"
VITEST = "pnpm --filter web exec vitest run --no-passWithNoTests --maxWorkers=2"
URL = r"https://github\.com/f1shyfang/pitstop/pull/[1-9][0-9]*"


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(f".{os.getpid()}.tmp")
    temp.write_text(json.dumps(obj, indent=2, sort_keys=True) + "\n")
    temp.replace(path)


def validate(manifest):
    require(re.fullmatch("[a-f0-9]{40}", manifest["baseline"]), "pin the baseline")
    require(re.fullmatch("[a-f0-9]{40}", manifest["wave_baseline"]), "pin the verified wave")
    require(re.fullmatch("[a-f0-9]{40}", manifest["track_base"]), "pin the track base")
    require(manifest["locks"] == LOCKS, "reserved file locks changed")
    nodes = {n["id"]: n for n in manifest["nodes"]}
    require(len(manifest["nodes"]) == len(nodes) and nodes.keys() == WAVES.keys(),
            "expected gate 0 and tracks A through H")
    owners, branches = {}, set()
    for i, n in nodes.items():
        require(n["wave"] == WAVES[i] and n["artifact_path"] == i + ".json", f"{i}: wave/path")
        branch = n["branch"]
        require(re.fullmatch(r"MichaelF/[a-z0-9-]+", branch) and branch not in branches,
                f"{i}: unsafe or duplicate branch")
        branches.add(branch)
        for key in ("model_hint", "reasoning_effort", "goal"):
            require(isinstance(n[key], str) and n[key].strip(), f"{i}: missing {key}")
        deps = n["depends_on"]
        require(deps == ([] if i == "0" else ["0"]), f"{i}: invalid dependencies")
        if i == "0":
            require(not n["owned_paths"] and n["pr_url"] == "https://github.com/f1shyfang/pitstop/pull/231"
                    and re.fullmatch("[a-f0-9]{40}", n["merged_head"]), "expected read-only #231")
        if i == "H":
            require(all(p.startswith("docs/") and p.endswith(".md") for p in n["owned_paths"]),
                    "H is a documentation track")
        else:
            require(n["suites"] and all(
                suite["files"] and all(re.fullmatch(r"src/[a-zA-Z0-9_./-]+", f)
                                       and ".." not in f for f in suite["files"])
                and suite.get("database") in (None, "q", "s", "a", "l", "r2", "w")
                for suite in n["suites"]), f"{i}: missing or unsafe test targets")
        require(isinstance(n["owned_paths"], list) and isinstance(n["forbidden_paths"], list),
                f"{i}: invalid path lists")
        for path in n["owned_paths"] + n["forbidden_paths"]:
            require(path == SQL or (re.fullmatch(r"[A-Za-z0-9_./-]+", path)
                    and not set(path.split("/")).intersection({"", ".", "..", ".git"})),
                    f"{i}: paths must be literal, normalized files")
        for path in n["owned_paths"]:
            require(path not in owners and path not in n["forbidden_paths"]
                    and (not path.startswith("apps/web/drizzle/") or path in (SQL, JOURNAL, SNAPSHOT)),
                    f"{i}: conflicting ownership of {path}")
            owners[path] = i
        for path, owner in LOCKS.items():
            require(path in n["owned_paths" if i == owner else "forbidden_paths"],
                    f"{i}: incorrect lock for {path}")
    require([(m["wave"], m["id"], m["status"]) for m in manifest["manual"]] ==
            [(2, "brand_only", "blocked"), (2, "rag", "blocked"),
             (2, "release", "blocked"), (3, "exploration", "deferred")],
            "manual pilots and release must remain gated")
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

    if node["id"] == "0":
        git(cwd, "merge-base", "--is-ancestor", node["merged_head"], base)
        git(cwd, "merge-base", "--is-ancestor", base, "origin/main")
        runbook = git(cwd, "show", f"{base}:docs/social-generation-runbook.md")
        for key in ("0061", "brand_only", "rag", "VERIFY_SOCIAL_SPEND_APPROVED",
                    "VERIFY_SOCIAL_MAX_UNITS", "Stop and recovery"):
            require(key in runbook, f"missing runbook control: {key}")
    if node["id"] == "E":
        sql = sorted(p for p in files if p.endswith(".sql"))
        if sql or JOURNAL in files or SNAPSHOT in files:
            old, new = read(base, JOURNAL)["entries"], read(head, JOURNAL)["entries"]
            added = new[len(old):]
            require(sql == ["apps/web/drizzle/0062_linkedin_outbound.sql"] and SNAPSHOT in files and new[:len(old)] == old and
                    [f"apps/web/drizzle/{e['tag']}.sql" for e in added] == sql and
                    all(int(e["tag"][:4]) == int(old[-1]["tag"][:4]) + j + 1 and
                        e["when"] > new[len(old) + j - 1]["when"] and
                        e["idx"] == len(old) + j for j, e in enumerate(added)) and
                    not git(cwd, "ls-tree", "--name-only", base, "--", *sql),
                    "only append new numbered migrations with matching journal entries")


def control_url():
    url = urlsplit(os.getenv("TEST_DATABASE_URL_UNPOOLED", ""))
    require(url.scheme in ("postgres", "postgresql") and url.hostname == "127.0.0.1"
            and url.port and url.path == "/test_social_q" and not url.query and not url.fragment,
            "set isolated TEST_DATABASE_URL_UNPOOLED for 127.0.0.1:PORT/test_social_q")
    return url


def commands(n):
    if n["id"] == "H":
        return
    yield "pnpm --filter web exec next typegen", None
    yield TSC, None
    for suite in n["suites"]:
        yield VITEST + " " + " ".join(suite["files"]), suite.get("database")


def check_tests(data, targets):
    files = data["testResults"]
    for target in targets:
        def matches(name):
            path = "/" + name.replace(chr(92), "/").lstrip("/")
            return "/" + target in path if target.endswith("/") else path.endswith("/" + target)
        require(any(matches(suite["name"]) for suite in files), f"missing suite {target}")
    cases = [case for suite in files for case in suite["assertionResults"]]
    require(cases and all(case["status"] == "passed" for case in cases)
            and all(s["assertionResults"] for s in files), "missing, skipped or failed tests")
    return len(cases)


def changed(base, head, *paths):
    return git(ROOT, "diff", "--no-renames", "--name-only", "-z",
               base, head, "--", *paths).split("\0")[:-1]


def check_reserved(paths):
    for path in paths:
        require(path not in LOCKS and not path.startswith("apps/web/drizzle/"),
                f"reserved pilot change: {path}")


def check_upstream_contract(wave, main, receipt):
    """Only upstream #243 changed a reserved file before the pilot series."""
    commit = receipt["commit"]
    require(re.fullmatch("[a-f0-9]{40}", commit) and receipt["pr_url"] ==
            "https://github.com/f1shyfang/pitstop/pull/243", "invalid upstream receipt")
    git(ROOT, "merge-base", "--is-ancestor", wave, commit)
    git(ROOT, "merge-base", "--is-ancestor", commit, main)
    check_reserved(changed(wave, commit + "^1"))
    changes = changed(commit + "^1", commit)
    require(SOCIAL_CONTRACT in changes and git(ROOT, "rev-parse", commit + ":" + SOCIAL_CONTRACT)
            == receipt["blob"], "upstream Social contract differs")
    check_reserved([p for p in changes if p != SOCIAL_CONTRACT])
    check_reserved(changed(commit, main))


def successors(wave, baseline, tracked):
    """Bind each reviewed replacement to its final Git mode and blob."""
    replacements = {}
    for path in changed(wave, baseline, *tracked):
        entry = git(ROOT, "ls-tree", baseline, "--", path).split()
        require(len(entry) >= 4 and entry[:2] == ["100644", "blob"],
                f"missing or non-regular successor: {path}")
        replacements[path] = entry[2]
    return replacements


def check_main(manifest, report):
    """Verify inclusion of the tested commits and their exact file contents."""
    nodes = validate(manifest)
    main = git(ROOT, "rev-parse", "--verify", "origin/main^{commit}")
    base = manifest["track_base"]
    wave, baseline = manifest["wave_baseline"], manifest["baseline"]
    git(ROOT, "merge-base", "--is-ancestor", base, wave)
    git(ROOT, "merge-base", "--is-ancestor", wave, baseline)
    tracked = []
    git(ROOT, "merge-base", "--is-ancestor", baseline, main)
    heads = {}
    for i, n in nodes.items():
        row = report[i].copy()
        checksum = row.pop("artifact_hash")
        head = row["head"]
        require(digest(row) == checksum and row["id"] == i and row["branch"] == n["branch"]
                and row["base"] == base and row["status"] == "verified" and not row["blockers"]
                and re.fullmatch("[0-9a-f]{40}", head)
                and (head == base if i == "0" else head != base), f"{i}: invalid verification")
        git(ROOT, "merge-base", "--is-ancestor", base, head)
        git(ROOT, "merge-base", "--is-ancestor", head, wave)
        files = git(ROOT, "diff", "--no-renames", "--name-only", "-z", base, head).split("\0")[:-1]
        require(files == row["touched_files"], f"{i}: changed file list")
        check_paths(n, files)
        check_content(ROOT, n, base, head, files)
        if i != "0":
            require(files and not git(ROOT, "diff", "--name-only", head, wave, "--", *files),
                    f"{i}: verified files changed at wave baseline")
            tracked.extend(files)
        heads[i] = head
    require(report["integration"] == dict(main=baseline, track_base=base, heads=heads,
                                          status="integrated"), "integration pins changed")
    require(all(report[g["id"]] == g for g in manifest["manual"]), "manual gates changed")
    check_upstream_contract(wave, main, report["upstream_contract"])
    require(successors(wave, baseline, tracked) == report["successors"],
            "reviewed successor list or contents changed")
    check_coordinator(baseline, main)
    return {"main": main, "track_base": base, "heads": heads, "status": "integrated"}


def evidence_hash():
    # Normalize line endings so a Windows checkout reproduces the same receipt.
    return hashlib.sha256((HERE / "pilot-review.md").read_text(encoding="utf-8").encode()).hexdigest()


def validate_pilots(manifest, plan):
    body = dict(plan)
    recorded = body.pop("input_hash")
    require(digest(body) == recorded, "pilot inputs changed")
    require(body["evidence_sha256"] == evidence_hash(), "pilot evidence changed")
    require(body["main"] == manifest["baseline"] and body["tracks"], "stale or empty pilot plan")
    for pin in ("base", "tree", "main"):
        require(re.fullmatch("[0-9a-f]{40}", body[pin]), "invalid pilot pin")
    require(body["brand_only"] is False and body["rag"] is False
            and body["live_spend"] is False, "pilot release controls changed")
    branches, heads, prs = set(), set(), set()
    for row in body["tracks"]:
        branch, head, url = row["branch"], row["head"], row["pr_url"]
        require(re.fullmatch(r"MichaelF/pilot-[a-z0-9-]+", branch) and branch not in branches
                and re.fullmatch("[0-9a-f]{40}", head) and head not in heads
                and re.fullmatch("[0-9a-f]{40}", row["merge"])
                and re.fullmatch(URL, url) and url not in prs, "invalid or duplicate pilot")
        branches.add(branch)
        heads.add(head)
        prs.add(url)


# The coordinator lands last. Neither staging.md nor experiment code is exempt.
COORDINATOR = {"scripts/workflow/" + name for name in (
    "README.md", "checkpoint.json", "manifest.json", "pilot-review.md", "pilots.json",
    "run_pitstop_dag.py", "test_pilot_checkpoint.py", "test_pitstop_dag.py",
)}


def check_coordinator(baseline, main):
    if main == baseline:
        return
    parents = git(ROOT, "show", "-s", "--format=%P", main).split()
    require(len(parents) == 2 and parents[0] == baseline
            and set(changed(baseline, main)) == COORDINATOR
            and not git(ROOT, "diff", "--name-only", main, "--", *sorted(COORDINATOR)),
            "main advanced beyond the reviewed coordinator")


def check_pilots(manifest, plan, main):
    """Reproduce every reviewed merge without touching a worktree or the index."""
    validate_pilots(manifest, plan)
    previous = plan["base"]
    git(ROOT, "merge-base", "--is-ancestor", manifest["wave_baseline"], previous)
    touched = {}
    for row in plan["tracks"]:
        head, merge = row["head"], row["merge"]
        parents = git(ROOT, "show", "-s", "--format=%P", merge).split()
        require(parents == [previous, head], "unexpected pilot order or head")
        paths = changed(git(ROOT, "merge-base", previous, head), head)
        require(paths, "empty pilot")
        check_reserved(paths)
        for path in paths:
            touched.setdefault(path, []).append(row["branch"])
        tree = git(ROOT, "merge-tree", "--write-tree", previous, head)
        require(tree == git(ROOT, "rev-parse", merge + "^{tree}"), "pilot merge differs")
        previous = merge
    require(previous == plan["main"] and tree == plan["tree"], "combined pilot tree differs from local CI")
    check_coordinator(previous, main)
    return {"status": "integrated", "main": main, "tree": tree, "input_hash": plan["input_hash"],
            "touched_files": touched, "brand_only": False, "rag": False, "live_spend": False}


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
        pinned = i == "0"
        cwd = (args.trees / i).resolve()
        require(cwd.is_dir(), f"missing worktree {cwd}")
        native = any(s.get("database") for s in n.get("suites", []))
        fixture = control_url().port if native else None
        inputs = [n, base, {d: r["input_hash"] for d, r in deps.items()}, fixture,
                  digest(Path(__file__).read_text()),
                  hashlib.sha256(args.worker.read_bytes()).hexdigest() if args.worker and not pinned else None]

        def snapshot():
            require(git(cwd, "rev-parse", "--show-toplevel") == str(cwd)
                    and git(cwd, "branch", "--show-current") == ("" if pinned else n["branch"]),
                    f"expected isolated {n['branch']} worktree")
            require(not git(cwd, "status", "--porcelain"), "commit or isolate dirty worktree")
            head = git(cwd, "rev-parse", "HEAD")
            if pinned:
                require(head == base, "gate must test the pinned merge")
            git(cwd, "merge-base", "--is-ancestor", base, head)
            paths = git(cwd, "diff", "--no-renames", "--name-only", "-z", base, head)
            result["touched_files"] = paths.split("\0")[:-1]
            check_paths(n, result["touched_files"])
            result.update(head=head, base=base, input_hash=digest([inputs, head]))
            return args.state / i / result["input_hash"] / n["artifact_path"]

        path = snapshot()
        match = {k: result[k] for k in ("id", "branch", "head", "base", "touched_files", "input_hash")}
        if pinned:
            check_content(cwd, n, base, base, [])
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
        require(pinned or result["touched_files"], "no committed track changes")
        if not pinned:
            check_content(cwd, n, base, result["head"], result["touched_files"])
        result["status"] = "failed"
        git(cwd, "diff", "--check", base, "HEAD")
        result["verify_output"] = f"git diff --check {base} HEAD passed\n"
        result["tests_passed"] = 0
        args.state.mkdir(parents=True, exist_ok=True)
        for cmd, db in commands(n):
            env = os.environ.copy()
            env.pop("TEST_DATABASE_URL_UNPOOLED", None)
            if db:
                env["TEST_DATABASE_URL_UNPOOLED"] = control_url()._replace(
                    path="/test_social_" + db).geturl()
            argv = shlex.split(cmd)
            with TemporaryDirectory(dir=args.state.resolve()) as tmp:
                report = Path(tmp) / "vitest.json"
                if "vitest" in argv:
                    argv.extend(["--reporter=json", f"--outputFile={report}"])
                proc = subprocess.run(argv, cwd=cwd, text=True, capture_output=True, env=env)
                result["verify_output"] += f"$ {cmd} (exit {proc.returncode})\n"
                if proc.returncode:
                    # Keep credentials, prompts and fixture data out of shared artifacts.
                    print(proc.stdout, proc.stderr, file=sys.stderr)
                    raise ValueError(f"verification failed: {cmd}")
                if "vitest" in argv:
                    targets = cmd.removeprefix(VITEST).split()
                    count = check_tests(json.loads(report.read_text()), targets)
                    result["tests_passed"] += count
                    result["verify_output"] += f"{count} tests passed\n"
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
    parser.add_argument("--check-pilots", action="store_true",
                        help="verify merged pilots against their parents and the local CI tree")
    parser.add_argument("--check-main", action="store_true",
                        help="verify checkpoint heads against fetched origin/main, without rerunning workers")
    parser.add_argument("--through", type=int, choices=range(4), default=0)
    parser.add_argument("--jobs", type=int, default=2)
    parser.add_argument("--trees", type=Path, default=ROOT.parent / "pitstop-tracks")
    parser.add_argument("--state", type=Path, default=ROOT.parent / "pitstop-state")
    parser.add_argument("--worker", type=Path, help="trusted executable reading JSON from stdin")
    parser.add_argument("--prepare", action="store_true", help="create missing isolated worktrees")
    parser.add_argument("--only", choices=list("ABCDEFGH"), action="append")
    parser.add_argument("--pr", action="append", default=[], help="ID=https://github.com/.../pull/N")
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text())
    nodes = validate(manifest)
    args.baseline = manifest["track_base"]
    if args.check_main or args.check_pilots:
        require(not (args.check_main and args.check_pilots), "choose one checkpoint")
        require(not (args.run or args.prepare or args.worker or args.only or args.pr or args.through),
                "use checkpoint checks separately")
        report = json.loads(args.manifest.with_name("checkpoint.json").read_text())
        integration = check_main(manifest, report)
        if args.check_pilots:
            plan = json.loads(args.manifest.with_name("pilots.json").read_text())
            require(plan["input_hash"] == report["pilot_input_hash"], "checkpoint inputs differ")
            result = check_pilots(manifest, plan, integration["main"])
            write(args.state / "pilots.json", result)
            print("verified merged pilot tree", result["tree"], "on", integration["main"])
            return 0
        write(args.state / "main.json", {**report, "integration": integration})
        print("verified integration", integration["main"])
        return 0
    require(args.jobs > 0, "use at least one job")
    args.prs = dict(p.split("=", 1) for p in args.pr)
    require(all(i in nodes and i != "0" and re.fullmatch(URL, url) for i, url in args.prs.items()), "invalid PR")
    if args.only:
        selected = {i: n for i, n in nodes.items() if i == "0" or i in args.only}
    else:
        selected = {i: n for i, n in nodes.items() if n["wave"] <= args.through}
    if args.prepare:
        for i, n in selected.items():
            dest = args.trees.resolve() / i
            if not dest.exists():
                branch = n["branch"]
                if i == "0":
                    git(ROOT, "worktree", "add", "--detach", str(dest), args.baseline)
                elif git(ROOT, "branch", "--list", branch):
                    git(ROOT, "worktree", "add", str(dest), branch)
                else:
                    git(ROOT, "worktree", "add", "-b", branch, str(dest), args.baseline)
    if not args.run:
        for i, n in nodes.items():
            print(n["wave"], i, n["branch"], "after", ", ".join(n["depends_on"]) or "start")
        for step in manifest["manual"]:
            print(step["wave"], step["id"], step["status"])
        return 0
    if args.worker:
        args.worker = args.worker.resolve(strict=True)
    done = schedule(selected, args.jobs, lambda n, deps: run_node(n, deps, args))
    for step in manifest["manual"]:
        if not args.only and step["wave"] <= args.through:
            done[step["id"]] = step
    write(args.state / "report.json", done)
    for i, r in done.items():
        print(i, r["status"], *r["blockers"])
    return int(any(r["status"] != "verified" for r in done.values()))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"workflow error: {error}")
