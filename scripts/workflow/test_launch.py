import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import launch
from run_pitstop_dag import git, HERE


class LauncherTests(unittest.TestCase):
    def test_expected_checks_track_dispatcher(self):
        help_text = subprocess.check_output(["./tools/ci/pr.sh", "--help"],
                                            cwd=launch.ROOT, text=True)
        self.assertEqual(help_text.split("Checks: ")[1].split(), launch.CHECKS["all"][1:])

    def test_root_anchored_patterns_and_reservations(self):
        lane = {"write_boundary": ["docs/*.md", "src/**/test?.py", "apps/web/drizzle/**"],
                "migration_range": [65, 65]}
        sql = "apps/web/drizzle/0065_feature.sql"
        launch.check_paths(lane, ["docs/a.md", "src/test1.py", "src/a/b/test2.py", sql])
        for path in ("other/docs/a.md", "docs/sub/a.md", "src/test11.py", "outside",
                     sql.replace("0065", "0066"), sql.replace("0065", "65"),
                     "apps/web/drizzle/meta/0066_snapshot.json"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                launch.check_paths(lane, [path])
        del lane["migration_range"]
        for path in (sql, launch.dag.JOURNAL):
            with self.assertRaises(ValueError):
                launch.check_paths(lane, [path])

    def test_journal_cannot_smuggle_another_number(self):
        def journal(tag):
            return json.dumps({"entries": [{"tag": t} for t in tag]})
        files = [launch.dag.JOURNAL, launch.MIGRATIONS + "0065_feature.sql"]
        with patch.object(launch, "git", side_effect=[journal([]), journal(["0066_other"])]):
            with self.assertRaisesRegex(ValueError, "journal"):
                launch.check_journal(None, "base", "head", files)

    def test_partial_registration_and_invalid_indices_fail(self):
        files = [launch.dag.JOURNAL, launch.MIGRATIONS + "0065_feature.sql"]
        for entry, extra in [({"idx": 0}, ["0066_other.sql"]), ({}, []), ({"idx": 65}, [])]:
            journal = {"entries": [dict(entry, tag="0065_feature")]}
            with self.subTest(entry=entry), patch.object(launch, "git", side_effect=[
                    json.dumps({"entries": []}), json.dumps(journal)]):
                with self.assertRaisesRegex(ValueError, "journal"):
                    launch.check_journal(None, "base", "head",
                                         files + [launch.MIGRATIONS + name for name in extra])

    def test_only_complete_last_summary_is_green(self):
        summary = "Local CI (42s)\n" + "".join(
            f"PASS {name} (2s)\n" for name in launch.FAST)
        rows = launch.parse_table("FAIL noise\n" + summary)
        self.assertTrue(launch.green(rows, "fast"))
        self.assertFalse(launch.green(rows, "default"))
        for tail in ("FAIL install (1s)  ./tools/ci/pr.sh --fast",
                     "BLOCKED core (Docker unavailable)  ./tools/ci/pr.sh --only core"):
            rows = launch.parse_table(summary + "Local CI (3s)\n" + tail)
            self.assertFalse(launch.green(rows, "fast"))
        for bad in ("PASS install (1s)", summary + "PASS install (2s)", "Local CI (0s)"):
            with self.assertRaises(ValueError):
                launch.parse_table(bad)

    def test_lane_limits_across_mixed_levels(self):
        levels = ["fast", "default"] * 4 + ["native", "all", "native"]
        lanes = {i: {"ci": level, "depends_on": []}
                 for i, level in enumerate(levels * 2)}
        active = {True: 0, False: 0}
        peak = active.copy()
        lock = threading.Lock()
        ready = threading.Barrier(11, timeout=5)

        def run(lane, deps):
            heavy = lane["ci"] in launch.HEAVY
            with lock:
                active[heavy] += 1
                peak[heavy] = max(peak[heavy], active[heavy])
            ready.wait()
            with lock:
                active[heavy] -= 1

        launch.schedule(lanes, run)
        self.assertEqual(peak, {True: 3, False: 8})

    def test_container_cap_includes_running_and_reserved_jobs(self):
        with TemporaryDirectory() as tmp, patch.object(launch, "STATE", Path(tmp)), \
                patch.object(launch, "running_containers", return_value=1) as count:
            a, b = Path(tmp) / "a", Path(tmp) / "b"
            a.mkdir()
            b.mkdir()
            (Path(tmp) / ".admission").touch()
            (Path(tmp) / ".parity").touch()
            with launch.capacity("fast", 1, a):
                count.assert_not_called()
            with self.assertRaisesRegex(ValueError, "Docker cap"), launch.capacity("default", 3, a):
                self.fail("insufficient capacity")
            with launch.capacity("native", 6, a):
                with patch.object(launch.time, "sleep", side_effect=TimeoutError):
                    with self.assertRaises(TimeoutError), launch.capacity("default", 6, b):
                        self.fail("existing reservation ignored")
            with launch.capacity("all", 4, b):
                pass


class WorkflowTests(unittest.TestCase):
    """Real worktrees and a local bare origin. No Codex or hosted services."""

    def setUp(self):
        temp = TemporaryDirectory(prefix="launch test ")
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.root = self.home / "coordinator"
        self.root.mkdir()
        self.state = self.home / "pitstop-state" / "alpha"
        self.tree = self.home / "pitstop-alpha"
        self.workflow = self.root / "scripts/workflow"
        self.workflow.mkdir(parents=True)
        for name in ("launch.py", "lane-preamble.md", "run_pitstop_dag.py"):
            shutil.copy(HERE / name, self.workflow)
        self.config = self.home / "plan.json"
        (self.home / "task.md").write_text("Document the alpha contract.")
        self.lane = dict(id="alpha", branch="MichaelF/alpha", ci="fast", depends_on=[],
                         prompt="task.md", write_boundary=["alpha.md"])
        self.plan(self.lane)
        self.env = dict(os.environ, PATH=f"{self.home}:{os.environ['PATH']}",
                        GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
        git(self.root, "init", "-q", "-b", "MichaelF/base")
        git(self.root, "config", "user.name", "Fixture")
        git(self.root, "config", "user.email", "fixture@example.invalid")
        git(self.root, "config", "core.hooksPath", os.devnull)
        git(self.root, "init", "-q", "--bare", str(self.home / "origin"))
        git(self.root, "remote", "add", "origin", str(self.home / "origin"))
        migration = self.root / launch.MIGRATIONS / "0064_prior.sql"
        migration.parent.mkdir(parents=True)
        migration.touch()
        journal = self.root / launch.dag.JOURNAL
        journal.parent.mkdir()
        journal.write_text(json.dumps({"entries": [{"idx": i} for i in range(51)]}))
        (journal.parent / "0050_snapshot.json").touch()
        self.script(self.home / "docker", """
case $1 in
    context) echo unix:///var/run/docker.sock ;;
    ps) echo called >> ../docker-calls ;;
    *) exit 1 ;;
esac
""")
        self.script(self.home / "gh", """
[[ "$*" == "pr list --repo f1shyfang/pitstop --state open --base main --head MichaelF/alpha "* ]]
if [[ -n ${NO_PR:-} ]]; then echo '[]'; exit; fi
echo '[{"url":"https://github.com/f1shyfang/pitstop/pull/'"${PR_NUMBER:-123}"'","state":"OPEN",
"baseRefName":"main","headRefName":"MichaelF/alpha","isCrossRepository":false,
"headRefOid":"'"${PR_SHA:-$(git rev-parse HEAD)}"'"}]'
""")
        self.script(self.root / "tools/ci/pr.sh", """
echo 'Local CI (5s)'
if [[ -n ${BAD_INSTALL:-} && -z "$*" ]]; then
    echo 'FAIL install (1s)  ./tools/ci/pr.sh --fast'
    exit 1
fi
echo 'PASS install (1s)'
if [[ "$*" == '--only policy' ]]; then
    if [[ -n ${BAD_POLICY:-} ]]; then echo 'FAIL policy (1s)'; exit 1; fi
    echo 'PASS policy (1s)'
else
    echo "run $*" >> ../levels
    if [[ -z "$*" || "$*" == --all ]]; then
        for check in trust policy lint types; do echo "PASS $check (1s)"; done
        if [[ -z ${FAST_ONLY:-} ]]; then
            for check in web-1 web-2 web-3 workspace build; do echo "PASS $check (1s)"; done
        fi
    fi
    if [[ "$*" == --native || "$*" == --all ]]; then
        for check in core creative-deletion research linked-draft parity social biome web-types; do
            echo "PASS $check (1s)"
        done
    fi
    if [[ "$*" == --all ]]; then echo "PASS worker (1s)"; fi
fi
""")
        git(self.root, "add", ".")
        git(self.root, "commit", "-qm", "fixture")
        git(self.root, "push", "origin", "HEAD:main")
        self.script(self.home / "codex", """
[[ $1 == exec ]]
prompt=$(cat)
[[ $prompt == *"24.22.1"* && $prompt == *"Document the alpha contract."* ]]
echo called >> ../calls
echo change >> "${TARGET:-alpha.md}"
if [[ -n ${APPEND:-} ]]; then
    python3 -c 'import json, pathlib
p = pathlib.Path("apps/web/drizzle/meta/_journal.json")
j = json.loads(p.read_text())
j["entries"].append(dict(idx=51, tag="0065_feature"))
p.write_text(json.dumps(j))'
    echo snapshot >> "apps/web/drizzle/meta/${APPEND}_snapshot.json"
fi
git add -A
git commit -qm work
if [[ -z ${NO_CI:-} ]]; then
    command=$(sed -n 's/^Final CI command: //p' <<< "$prompt")
    bash -c "$command"
fi
if [[ -n ${STALE:-} ]]; then git commit --allow-empty -qm later; fi
if [[ -z ${UNPUSHED:-} ]]; then git push origin HEAD; fi
""")

    def script(self, path, body):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("#!/bin/bash\nset -eu\n" + body)
        path.chmod(0o755)

    def plan(self, *lanes):
        self.config.write_text(json.dumps({"lanes": lanes}))

    def invoke(self, *args, success=True, **env):
        result = subprocess.run([sys.executable, self.workflow / "launch.py", self.config, *args],
                                cwd=self.root, text=True, capture_output=True, env=self.env | env)
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return result.stdout + result.stderr

    def report(self):
        return json.loads((self.state / "report.json").read_text())

    def test_dry_run_is_read_only_and_topological(self):
        self.plan(dict(self.lane, id="beta", branch="MichaelF/beta", depends_on=["alpha"]),
                  self.lane)
        before = set(self.home.rglob("*"))
        plan = self.invoke("--dry-run")
        self.assertLess(plan.index("alpha"), plan.index("beta"))
        self.assertEqual(set(self.home.rglob("*")), before)
        self.assertFalse(git(self.root, "branch", "--list", "MichaelF/alpha"))

    def test_invalid_configs(self):
        for change in (dict(id="../bad"), dict(branch="main"), dict(ci="policy"),
                       dict(depends_on=["alpha"]), dict(depends_on=["missing"]),
                       dict(write_boundary=["../**"]), dict(migration_range=[64, 65]),
                       dict(migration_range=[66, 67])):
            with self.subTest(change=change):
                self.plan(self.lane | change)
                self.invoke("--dry-run", success=False)
        self.plan(dict(self.lane, migration_range=[65, 66]),
                  dict(self.lane, id="beta", branch="MichaelF/beta", migration_range=[66, 66]))
        self.assertIn("already reserved", self.invoke("--dry-run", success=False))

    def test_verified_resume_and_invalidation(self):
        self.invoke()
        report = self.report()
        self.assertEqual(report["head"], git(self.tree, "rev-parse", "HEAD"))
        self.assertEqual(report["touched_files"], ["alpha.md"])
        self.assertEqual(report["policy"]["policy"]["status"], "PASS")
        self.assertEqual(set(report["checks"]), set(launch.DEFAULT))
        self.assertIn("cached", self.invoke())
        (self.state / "ci.log").unlink()
        self.invoke()
        git(self.tree, "commit", "--allow-empty", "-qm", "changed head")
        self.invoke()
        self.assertEqual((self.home / "calls").read_text().splitlines(), ["called"] * 3)

    def test_replacement_pr_refreshes_cached_handoff_without_relaunch(self):
        self.invoke()
        before = self.report()
        for _ in range(2):
            self.assertIn("cached", self.invoke(PR_NUMBER="124"))
            report = self.report()
            self.assertEqual(report["pr_url"], "https://github.com/f1shyfang/pitstop/pull/124")
            self.assertEqual(report["head"], before["head"])
            self.assertEqual(report["checks"], before["checks"])
            self.assertEqual(report.pop("artifact_hash"), launch.dag.digest(report))
        self.assertEqual((self.home / "calls").read_text().splitlines(), ["called"])

    def test_missing_pr_blocks_dependents_and_invalidates_resume(self):
        self.invoke()
        self.assertEqual(self.report()["pr_url"], "https://github.com/f1shyfang/pitstop/pull/123")
        self.plan(self.lane, dict(self.lane, id="beta", branch="MichaelF/beta", depends_on=["alpha"]))
        for env in (dict(NO_PR="1"), dict(PR_SHA="wrong"), dict(NO_PR="1")):
            self.assertIn("expected one open PR", self.invoke(success=False, **env))
            self.assertEqual(self.report()["status"], "failed")
            self.assertFalse((self.home / "pitstop-beta").exists())

    def test_fast_receipt_is_insufficient(self):
        self.assertIn("failed default CI", self.invoke(success=False, FAST_ONLY="1"))
        self.assertTrue((self.home / "docker-calls").exists())

    def test_native_and_all_gate_coverage(self):
        self.plan(dict(self.lane, ci="native"))
        self.invoke()
        self.assertEqual(set(self.report()["native_checks"]), set(launch.CHECKS["native"]))
        self.assertEqual(set(self.report()["checks"]), set(launch.DEFAULT))
        self.assertIn("cached", self.invoke())
        self.plan(dict(self.lane, ci="all"))
        self.invoke()
        self.assertEqual((self.home / "levels").read_text().splitlines(),
                         ["run ", "run --native", "run --all"])

    def test_unregistered_sql_is_rejected(self):
        self.plan(dict(self.lane, write_boundary=["**"], migration_range=[65, 65]))
        self.assertIn("journal append", self.invoke(success=False, TARGET=launch.MIGRATIONS + "0065_feature.sql"))

    def test_snapshot_uses_journal_index(self):
        self.plan(dict(self.lane, write_boundary=["**"], migration_range=[65, 65]))
        self.invoke(TARGET=launch.MIGRATIONS + "0065_feature.sql", APPEND="0051")

    def test_base_snapshot_cannot_change(self):
        self.plan(dict(self.lane, write_boundary=["**"], migration_range=[65, 65]))
        self.assertIn("outside migration range", self.invoke(
            success=False, TARGET=launch.MIGRATIONS + "0065_feature.sql", APPEND="0050"))

    def test_missing_or_stale_table_and_unpushed_head(self):
        for mode, message in (("NO_CI", "ci.log"), ("STALE", "another head"),
                              ("UNPUSHED", "pushed branch")):
            with self.subTest(mode=mode):
                self.assertIn(message, self.invoke(success=False, **{mode: "1"}))
                self.assertEqual(self.report()["status"], "failed")

    def test_failed_install_survives_an_unpushed_worker_failure(self):
        self.invoke(success=False, BAD_INSTALL="1")
        report = self.report()
        self.assertEqual(report["checks"]["install"]["status"], "FAIL")
        self.assertEqual(report["status"], "failed")
        self.assertIn("codex exited 1", report["blockers"])

    def test_policy_is_independent_and_blocks_descendants(self):
        self.plan(self.lane, dict(self.lane, id="beta", branch="MichaelF/beta",
                                  depends_on=["alpha"]))
        self.assertIn("independent policy failed", self.invoke(success=False, BAD_POLICY="1"))
        self.assertEqual(self.report()["checks"]["policy"]["status"], "PASS")
        self.assertEqual(self.report()["policy"]["policy"]["status"], "FAIL")
        self.assertFalse((self.home / "pitstop-beta").exists())

    def test_invalid_migration_fails_even_under_broad_glob(self):
        self.plan(dict(self.lane, write_boundary=["**"], migration_range=[65, 65]))
        path = launch.MIGRATIONS + "0066_extra.sql"
        self.assertIn("outside migration range", self.invoke(success=False, TARGET=path))

    def test_out_of_scope_commit_fails(self):
        self.assertIn("outside write boundary", self.invoke(success=False, TARGET="other.md"))
        self.assertEqual(self.report()["touched_files"], ["other.md"])

    def test_worker_check_keeps_pinned_base_when_main_advances(self):
        self.plan(self.lane, dict(self.lane, id="beta", branch="MichaelF/beta",
                                  depends_on=["alpha"], migration_range=[65, 65]))
        self.script(self.home / "gh", """
[[ $1 == pr && $2 == list ]]
while [[ $# -gt 0 ]]; do
    if [[ $1 == --head ]]; then branch=$2; shift; fi
    shift
done
if [[ -n ${NO_PR:-} ]]; then echo '[]'; exit; fi
echo '[{"url":"https://github.com/f1shyfang/pitstop/pull/'"${PR_NUMBER:-123}"'","state":"OPEN",
"baseRefName":"main","headRefName":"'"$branch"'","isCrossRepository":false,
"headRefOid":"'"${PR_SHA:-$(git rev-parse HEAD)}"'"}]'
""")
        codex = self.home / "codex"
        script = codex.read_text().replace(
            "    command=$(sed",
            "    touch ../coordinator/" + launch.MIGRATIONS + "0065_main.sql\n"
            "    git -C ../coordinator add " + launch.MIGRATIONS + "0065_main.sql\n"
            "    git -C ../coordinator commit --allow-empty -qm \"advance temporary main\"\n"
            "    git -C ../coordinator push origin HEAD:main\n"
            "    command=$(sed",
        ).replace(
            "    bash -c \"$command\"",
            "    echo \"$command\" >> ../commands\n"
            "    bash -c \"$command\"",
        )
        self.assertIn("advance temporary main", script)
        self.assertIn("../commands", script)
        codex.write_text(script)
        base = git(self.root, "rev-parse", "origin/main")
        output = self.invoke()
        self.assertIn("alpha: verified", output)
        self.assertIn("beta: verified", output)
        # Main really advanced mid-run and took the migration beta reserved.
        self.assertNotEqual(git(self.root, "rev-parse", "origin/main"), base)
        self.assertIn("0065_main.sql", git(self.root, "ls-tree", "-r", "--name-only",
                                           "origin/main", "--", launch.MIGRATIONS))
        # Each worker check validated against the pinned base, not the moved main.
        commands = (self.home / "commands").read_text().splitlines()
        self.assertEqual(len(commands), 2)
        self.assertEqual({c.split("--check ")[1].split()[0] for c in commands}, {"alpha", "beta"})
        for command in commands:
            self.assertIn(f"--base {base}", command)
        for name in ("alpha", "beta"):
            folder = self.home / "pitstop-state" / name
            report = json.loads((folder / "report.json").read_text())
            self.assertEqual(report["status"], "verified")
            self.assertEqual(report["base"], base)
            self.assertTrue((folder / "ci.log").exists())
            self.assertNotIn("already reserved", (folder / "worker.log").read_text())

    def test_check_base_flag_validation_and_standalone_fallback(self):
        self.invoke()
        base = self.report()["base"]

        def check(*args, cwd=None):
            return subprocess.run([sys.executable, self.workflow / "launch.py", self.config, *args],
                                  cwd=cwd or self.tree, text=True, capture_output=True, env=self.env)

        # A standalone check without --base still resolves the local origin/main.
        result = check("--check", "alpha")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        result = check("--check", "alpha", "--base", base)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for bad, message in (("not-a-sha", "invalid pinned base"), ("0" * 40, "unknown pinned base")):
            with self.subTest(bad=bad):
                result = check("--check", "alpha", "--base", bad)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stdout + result.stderr)
        # A pinned base the lane head does not descend from fails before CI runs.
        git(self.root, "commit", "--allow-empty", "-qm", "advance main")
        git(self.root, "push", "origin", "HEAD:main")
        advanced = git(self.root, "rev-parse", "origin/main")
        receipt = (self.state / "ci.log").read_text()
        result = check("--check", "alpha", "--base", advanced)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not descend from the pinned base", result.stdout + result.stderr)
        self.assertEqual((self.state / "ci.log").read_text(), receipt)
        # --base is rejected outside worker check mode.
        result = check("--base", base, cwd=self.root)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("--base requires --check", result.stdout + result.stderr)
