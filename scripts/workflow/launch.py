#!/usr/bin/env python3
"""Launch trusted Codex lanes from a single origin/main snapshot."""
import argparse
from contextlib import contextmanager, ExitStack
from fnmatch import fnmatchcase
import fcntl
from functools import lru_cache
from graphlib import TopologicalSorter
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys
import threading
import time

# Planning must not create __pycache__ in the workflow checkout.
if __name__ == "__main__":
    sys.dont_write_bytecode = True
import run_pitstop_dag as dag
from run_pitstop_dag import git, require

ROOT = dag.ROOT
STATE = ROOT.parent / "pitstop-state"
PREAMBLE = dag.HERE / "lane-preamble.md"
FAST = "install trust policy lint types".split()
DEFAULT = FAST + "web-1 web-2 web-3 workspace build".split()
NATIVE = "core creative-deletion research linked-draft parity social biome web-types".split()
CHECKS = {"fast": FAST, "default": DEFAULT, "native": ["install", *NATIVE],
          "all": DEFAULT + NATIVE + ["worker"], "policy": ["install", "policy"]}
HEAVY = {"native", "all"}
MIGRATIONS = "apps/web/drizzle/"


def load_lanes(path, base):
    config = json.loads(path.read_text())
    require(isinstance(config, dict), "expected a JSON object")
    cap = config.get("container_cap", 9)
    require(type(cap) is int and cap > 0, "invalid container_cap")
    existing = git(ROOT, "ls-tree", "-r", "--name-only", base, "--", MIGRATIONS)
    reserved = {int(n) for n in re.findall(r"/([0-9]{4})_[^/\n]+\.sql$", existing, re.M)}
    lanes, branches = {}, set()
    for lane in config["lanes"]:
        name, branch = lane["id"], lane["branch"]
        require(re.fullmatch(r"[A-Za-z0-9_][\w-]*", name, re.ASCII) and name not in lanes and name != "state",
                f"unsafe or duplicate id: {name}")
        require(re.fullmatch(r"MichaelF/[A-Za-z0-9_-]+", branch) and branch not in branches,
                f"{name}: unsafe or duplicate branch")
        branches.add(branch)
        require(lane["ci"] in CHECKS and lane["ci"] != "policy", f"{name}: invalid level")
        deps = lane["depends_on"]
        require(isinstance(deps, list) and len(set(deps)) == len(deps),
                f"{name}: invalid dependencies")
        patterns = lane["write_boundary"]
        require(isinstance(patterns, list) and patterns and all(
            isinstance(p, str) and not {"", ".", "..", ".git"}.intersection(p.split("/"))
            for p in patterns), f"{name}: invalid write boundary")
        if "migration_range" in lane:
            start, end = lane["migration_range"]
            require(type(start) is int and type(end) is int and 63 <= start <= end <= 66,
                    f"{name}: expected migration range within 0063–0066")
            for number in range(start, end + 1):
                require(number not in reserved, f"{name}: migration {number:04} already reserved")
                reserved.add(number)
        lane["task"] = (path.parent / lane["prompt"]).read_text().strip()
        require(lane["task"], f"{name}: empty prompt")
        lanes[name] = lane
    require(lanes and all(set(n["depends_on"]) <= lanes.keys() for n in lanes.values()),
            "empty plan or missing dependency")
    order = TopologicalSorter({k: n["depends_on"] for k, n in lanes.items()})
    return {k: lanes[k] for k in order.static_order()}, cap


def matches(path, pattern):
    """Root-anchored globs. Only ** crosses directory separators."""
    parts, globs = path.split("/"), pattern.split("/")

    @lru_cache(None)
    def match(i, j):
        if j == len(globs):
            return i == len(parts)
        if globs[j] == "**":
            return match(i, j + 1) or (i < len(parts) and match(i + 1, j))
        return i < len(parts) and fnmatchcase(parts[i], globs[j]) and match(i + 1, j + 1)

    return match(0, 0)


def check_paths(lane, paths, snapshots=()):
    start, end = lane.get("migration_range", (1, 0))
    numbers = set()
    for path in paths:
        require(any(matches(path, g) for g in lane["write_boundary"]),
                f"outside write boundary: {path}")
        if path.startswith(MIGRATIONS):
            if path == dag.JOURNAL:
                require(start <= end, "unreserved migration journal")
            elif path not in snapshots:
                number = re.fullmatch(r"([0-9]{4})_[\w-]+\.sql", path.removeprefix(MIGRATIONS))
                require(number and start <= int(number[1]) <= end,
                        f"outside migration range: {path}")
                require(number[1] not in numbers, f"duplicate migration: {path}")
                numbers.add(number[1])


def check_journal(tree, base, head, files):
    sql = sorted(p for p in files if p.startswith(MIGRATIONS) and p.endswith(".sql"))
    if dag.JOURNAL not in files:
        require(not sql, "new SQL requires a migration journal append")
        return set()
    old, new = [json.loads(git(tree, "show", f"{rev}:{dag.JOURNAL}"))
                for rev in (base, head)]
    prior, entries = old.pop("entries"), new.pop("entries")
    appended = entries[len(prior):]
    added = [MIGRATIONS + entry["tag"] + ".sql" for entry in appended]
    require(old == new and appended and entries[:len(prior)] == prior and added == sql,
            "journal must append only the reserved SQL files")
    snapshots = set()
    for idx, entry in enumerate(appended, len(prior)):
        require(type(entry.get("idx")) is int and entry["idx"] == idx,
                "invalid appended journal index")
        snapshots.add(f"{MIGRATIONS}meta/{idx:04}_snapshot.json")
    require(not git(tree, "ls-tree", "--name-only", base, "--", *snapshots),
            "cannot replace an existing migration snapshot")
    return snapshots


def parse_table(output):
    headers = list(re.finditer(r"^Local CI \((\d+)s\)$", output, re.M))
    require(headers, "missing pr.sh summary table")
    rows = {}
    for line in output[headers[-1].end():].strip().splitlines():
        row = re.fullmatch(r"(PASS|FAIL|BLOCKED) ([\w-]+) \(([^)]+)\)(?:  .*)?", line)
        require(row and row[2] not in rows, f"invalid CI row: {line}")
        rows[row[2]] = {"status": row[1], "detail": row[3]}
    require(rows, "empty pr.sh summary table")
    return rows


def green(rows, level):
    return rows.keys() == set(CHECKS[level]) and all(
        row["status"] == "PASS" and re.fullmatch(r"\d+s", row["detail"])
        for row in rows.values())


def running_containers():
    def docker(*args):
        return subprocess.check_output(["docker", *args], text=True, timeout=15).strip()

    endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
    require(endpoint.startswith("unix://"), "local Docker socket required")
    return len(docker("ps", "-q").splitlines())


def try_lock(file):
    try:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False


@contextmanager
def capacity(level, cap, folder):
    """Reserve the three-job peak before pr.sh starts. Locks die with the process."""
    if level == "fast":
        yield
        return
    with ExitStack() as stack:
        if level in HEAVY:
            # Parity always binds 55507, including in --all.
            parity = stack.enter_context((STATE / ".parity").open("r"))
            fcntl.flock(parity, fcntl.LOCK_EX)
        while True:
            with (STATE / ".admission").open("r") as gate:
                fcntl.flock(gate, fcntl.LOCK_EX)
                active = 0
                for path in STATE.glob("*/.containers"):
                    with path.open("r") as other:
                        if not try_lock(other):
                            active += 1
                # Count even unrelated containers. An active lane may still
                # start three jobs, so err on the side of under-utilization.
                running = running_containers()
                if running + 3 * (active + 1) <= cap:
                    slot = stack.enter_context((folder / ".containers").open("a"))
                    require(try_lock(slot), "lane already running CI")
                    break
                require(active, f"Docker cap {cap}: {running} running, need three free")
            time.sleep(2)
        yield


def clean_head(tree):
    require(not git(tree, "status", "--porcelain"), "dirty lane worktree")
    return git(tree, "rev-parse", "HEAD")


def run_ci(tree, level, log):
    args = {"default": [], "policy": ["--only", "policy"]}.get(level, ["--" + level])
    head = clean_head(tree)
    with log.open("w") as stream:
        print("HEAD", head, file=stream, flush=True)
        result = subprocess.run(["./tools/ci/pr.sh", *args], cwd=tree, stdout=stream,
                                stderr=subprocess.STDOUT)
        require(clean_head(tree) == head, "head changed during CI")
        print("EXIT", result.returncode, file=stream)
    return result.returncode


def read_ci(log, head):
    output = log.read_text(errors="replace")
    require(output.startswith(f"HEAD {head}\n"), "CI table is for another head")
    table, sep, code = output.rstrip().rpartition("\nEXIT ")
    require(sep, "incomplete CI log")
    return parse_table(table), code == "0"


def final_checks(level, folder):
    if level == "all":
        return [("all", folder / "ci.log", "checks")]
    checks = [("default", folder / "ci.log", "checks")]
    if level == "native":
        checks.append(("native", folder / "native.log", "native_checks"))
    return checks


def evidence_matches(report, folder, policy, level):
    try:
        for expected, log, key in final_checks(level, folder) + [("policy", policy, "policy")]:
            rows, passed = read_ci(log, report["head"])
            if not passed or not green(rows, expected) or report[key] != rows:
                return False
        return True
    except (OSError, KeyError, ValueError):
        return False


def worktree(lane):
    return ROOT.parent / ("pitstop-" + lane["id"])


def prepare(tree, branch, base):
    require(tree != ROOT, "lane cannot reuse the coordinator worktree")
    if not tree.exists():
        if git(ROOT, "branch", "--list", branch):
            git(ROOT, "worktree", "add", str(tree), branch)
        else:
            git(ROOT, "worktree", "add", "-b", branch, str(tree), base)
    require(not tree.is_symlink() and git(tree, "rev-parse", "--show-toplevel") == str(tree)
            and git(tree, "branch", "--show-current") == branch
            and git(tree, "rev-parse", "--path-format=absolute", "--git-common-dir")
            == git(ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"),
            f"wrong worktree for {branch}")


def pushed(tree, branch, head):
    ref = "refs/heads/" + branch
    return git(tree, "ls-remote", "--refs", "origin", ref) == f"{head}\t{ref}"


def open_pr(tree, branch, head):
    output = subprocess.check_output([
        "gh", "pr", "list", "--repo", "f1shyfang/pitstop", "--state", "open",
        "--base", "main", "--head", branch,
        "--json", "url,state,baseRefName,headRefName,headRefOid,isCrossRepository",
    ], cwd=tree, text=True, timeout=30)
    urls = [pr["url"] for pr in json.loads(output)
            if pr["state"] == "OPEN" and pr["baseRefName"] == "main"
            and pr["headRefName"] == branch and pr["headRefOid"] == head
            and pr["isCrossRepository"] is False and re.fullmatch(dag.URL, pr["url"])]
    require(len(urls) == 1, f"expected one open PR to main for {branch} at {head}")
    return urls[0]


def execute(lane, deps, base, path, preamble):
    name, branch = lane["id"], lane["branch"]
    tree, folder = worktree(lane), STATE / name
    folder.mkdir(parents=True, exist_ok=True)
    report, log = folder / "report.json", folder / "worker.log"
    policy = folder / "policy.log"
    inputs = dag.digest([lane, base, preamble, Path(__file__).read_text(),
                         {k: v["input_hash"] for k, v in deps.items()}])
    result = dict(id=name, branch=branch, base=base, ci=lane["ci"], input_hash=inputs, status="failed",
                  head=None, touched_files=[], checks={}, policy={}, blockers=[])
    try:
        waiting = [k for k, v in deps.items() if v["status"] != "verified"]
        if waiting:
            result["status"] = "blocked"
            raise ValueError("waiting for " + ", ".join(waiting))
        prepare(tree, branch, base)
        before = git(tree, "rev-parse", "HEAD")
        result["head"] = before
        cached = dag.cached(report, dict(input_hash=dag.digest([inputs, before]), head=before))
        if (cached and evidence_matches(cached, folder, policy, lane["ci"])
                and not git(tree, "status", "--porcelain") and pushed(tree, branch, before)):
            url = open_pr(tree, branch, before)
            if url != cached["pr_url"]:
                cached["pr_url"] = url
                del cached["artifact_hash"]
                cached["artifact_hash"] = dag.digest(cached)
                dag.write(report, cached)
            print(f"{name}: cached {before}", flush=True)
            return cached

        checks = final_checks(lane["ci"], folder)
        for _, receipt, _ in checks:
            receipt.unlink(missing_ok=True)
        policy.unlink(missing_ok=True)
        check = shlex.join(["python3", str(Path(__file__).resolve()), str(path),
                            "--check", name, "--base", base])
        spec = {k: v for k, v in lane.items() if k != "task"}
        prompt = (f"{preamble}\n\nLane: {json.dumps(spec)}\nBase: {base}\n"
                  f"Final CI command: {check}\n\n{lane['task']}\n")
        print(f"{name}: starting {branch}", flush=True)
        with log.open("w") as stream:
            worker = subprocess.run(["codex", "exec", "--add-dir", str(folder), "-"],
                                    text=True, input=prompt, cwd=tree, stdout=stream,
                                    stderr=subprocess.STDOUT)
        head = git(tree, "rev-parse", "HEAD")
        paths = git(tree, "diff", "--name-only", "--no-renames", "-z", base, head)
        files = paths.split("\0")[:-1]
        result.update(head=head, touched_files=files, input_hash=dag.digest([inputs, head]))
        if worker.returncode:
            result["blockers"].append(f"codex exited {worker.returncode}")
        for level, receipt, key in checks:
            try:
                result[key], passed = read_ci(receipt, head)
                require(passed and green(result[key], level), f"incomplete or failed {level} CI")
            except (OSError, ValueError) as exc:
                result["blockers"].append(str(exc))

        require(git(tree, "branch", "--show-current") == branch, "worker changed branch")
        require(clean_head(tree) == head and files, "no clean committed changes")
        git(tree, "merge-base", "--is-ancestor", base, head)
        # Include both sides of renames and changes later reverted in the branch.
        history = git(tree, "log", "--format=", "--no-renames", "--name-only", "-z",
                      f"{base}..{head}", "--")
        touched = set(files) | set(history.split("\0")[:-1])
        metadata = {p for p in touched if p.startswith(MIGRATIONS + "meta/") and p != dag.JOURNAL}
        check_paths(lane, touched - metadata)
        snapshots = check_journal(tree, base, head, files)
        check_paths(lane, metadata, snapshots)
        require(pushed(tree, branch, head), "head does not match pushed branch")
        run_ci(tree, "policy", policy)
        result["policy"], passed = read_ci(policy, head)
        if not passed or not green(result["policy"], "policy"):
            result["blockers"].append("independent policy failed")
        require(clean_head(tree) == head and pushed(tree, branch, head), "head moved")
        if not result["blockers"]:
            result.update(status="verified", verify_output=f"policy passed at {head}",
                          pr_url=open_pr(tree, branch, head))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        result["blockers"].append(str(exc))
    result["artifact_hash"] = dag.digest(result)
    dag.write(report, result)
    print(f"{name}: {result['status']}", *result["blockers"], flush=True)
    return result


def schedule(lanes, execute_lane):
    heavy, light = threading.Semaphore(3), threading.Semaphore(8)

    def run(lane, deps):
        with heavy if lane["ci"] in HEAVY else light:
            return execute_lane(lane, deps)

    return dag.schedule(lanes, 11, run)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--check", metavar="LANE", help="run this worker's final pr.sh level")
    parser.add_argument("--base", help="pinned origin/main commit to check against (requires --check)")
    args = parser.parse_args()
    with ExitStack() as stack:
        if not args.dry_run and not args.check:
            STATE.mkdir(exist_ok=True)
            lock = stack.enter_context((STATE / ".launcher").open("a"))
            require(try_lock(lock), "another launcher is running")
            git(ROOT, "fetch", "origin", "main")
        return dispatch(args)


def dispatch(args):
    path = args.file.resolve()
    require(args.base is None or args.check, "--base requires --check")
    if args.base is None:
        base = git(ROOT, "rev-parse", "origin/main")
    else:
        require(re.fullmatch(r"[0-9a-f]{40}", args.base), "invalid pinned base")
        try:
            base = git(ROOT, "rev-parse", "--verify", f"{args.base}^{{commit}}")
        except ValueError:
            base = ""
        require(base == args.base, "unknown pinned base")
    lanes, cap = load_lanes(path, base)
    preamble = PREAMBLE.read_text()
    if args.dry_run:
        print(f"origin/main {base} | native/all <= 3 | fast/default <= 8 | containers <= {cap}")
        for name, lane in lanes.items():
            after = ",".join(lane["depends_on"]) or "-"
            numbers = "-".join(f"{n:04}" for n in lane.get("migration_range", [])) or "-"
            print(f"{name} {lane['branch']} ../pitstop-{name} ci={lane['ci']} "
                  f"after={after} migrations={numbers} writes={','.join(lane['write_boundary'])}")
        return 0
    if args.check:
        lane = lanes[args.check]
        tree, folder = worktree(lane), STATE / args.check
        require(Path.cwd() == tree, "run the final check in the lane worktree")
        head = clean_head(tree)
        if args.base is not None:
            require(git(tree, "merge-base", base, head) == base,
                    "lane head does not descend from the pinned base")
        for level, log, _ in final_checks(lane["ci"], folder):
            with capacity(level, cap, folder):
                require(clean_head(tree) == head, "head changed between CI runs")
                code = run_ci(tree, level, log)
            output = log.read_text(errors="replace")
            print(output.splitlines()[0])
            print(output[output.rfind("Local CI ("):] if "Local CI (" in output else output[-2000:])
            if code:
                return code
            rows, passed = read_ci(log, head)
            require(passed and green(rows, level), f"incomplete or failed {level} CI")
        return 0

    for name in (".admission", ".parity"):
        (STATE / name).touch()
    results = schedule(lanes, lambda lane, deps: execute(lane, deps, base, path, preamble))
    return int(any(r["status"] != "verified" for r in results.values()))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
        sys.exit(f"launch: {error}")
