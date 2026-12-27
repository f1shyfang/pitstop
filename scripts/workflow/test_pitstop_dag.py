import json
import os
import re
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import run_pitstop_dag as dag


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((dag.HERE / "manifest.json").read_text())
        self.nodes = dag.validate(self.manifest)

    def test_locks_and_forbidden_paths(self):
        for path, owner in dag.LOCKS.items():
            self.nodes["B"]["owned_paths"].append(path)
            with self.assertRaises(ValueError):
                dag.validate(self.manifest)
            self.nodes["B"]["owned_paths"].pop()
            self.assertIn(path, self.nodes[owner]["owned_paths"])
        for path in ("../main", "apps/web/**", "apps/web/drizzle/0060_extra.sql"):
            self.nodes["B"]["owned_paths"].append(path)
            with self.assertRaises(ValueError):
                dag.validate(self.manifest)
            self.nodes["B"]["owned_paths"].pop()
        with self.assertRaises(ValueError):
            dag.check_paths(self.nodes["B"], ["pnpm-lock.yaml"])
        dag.check_paths(self.nodes["E"], ["apps/web/drizzle/0062_linkedin_outbound.sql"])

    def test_briefs_match_ownership_and_verification(self):
        for i, node in self.nodes.items():
            if i == "0":
                continue
            brief = (dag.HERE / "briefs" / f"{i}.md").read_text()
            self.assertIn(node["branch"], brief)
            self.assertIn(self.manifest["track_base"], brief)
            paths = re.findall(r"^- `([^`]+)`$", brief, re.MULTILINE)
            self.assertCountEqual(paths, [
                "apps/web/drizzle/0062_linkedin_outbound.sql" if p == dag.SQL else p
                for p in node["owned_paths"]
            ])
            for command, _ in dag.commands(node):
                self.assertIn(command, brief)

    def test_checkpoint_integrity(self):
        checkpoint = json.loads((dag.HERE / "checkpoint.json").read_text())
        for i, n in self.nodes.items():
            row = checkpoint[i]
            checksum = row.pop("artifact_hash")
            self.assertEqual(dag.digest(row), checksum)
            self.assertEqual(row["branch"], n["branch"])
            self.assertEqual(row["base"], self.manifest["track_base"])
            self.assertRegex(row["pr_url"], dag.URL)
            dag.check_paths(n, row["touched_files"])
        self.assertEqual(checkpoint["integration"], {
            "main": self.manifest["baseline"],
            "track_base": self.manifest["track_base"],
            "heads": {i: checkpoint[i]["head"] for i in self.nodes},
            "status": "integrated",
        })
        for gate in self.manifest["manual"]:
            self.assertEqual(checkpoint[gate["id"]], gate)

    def test_main_requires_verified_commits_and_exact_contents(self):
        report = json.loads((dag.HERE / "checkpoint.json").read_text())
        paths = {report[i]["head"]: report[i]["touched_files"] for i in self.nodes}
        main = self.manifest["baseline"]
        drift = ""

        def repository(_, command, *args):
            if command == "rev-parse":
                return main
            if command == "diff" and "--no-renames" in args:
                if "--" in args:
                    return ""
                return "".join(p + "\0" for p in paths[args[-1]])
            if command == "diff":
                return drift
            self.assertEqual(command, "merge-base")
            return ""

        with patch.object(dag, "git", side_effect=repository), patch.object(dag, "check_content"), \
                patch.object(dag, "check_upstream_contract"), \
                patch.object(dag, "successors", return_value=report["successors"]):
            integration = dag.check_main(self.manifest, report)
            self.assertEqual(integration["main"], main)
            self.assertEqual(set(integration["heads"]), set(self.nodes))
            drift = "unverified.ts"
            with self.assertRaisesRegex(ValueError, "changed at wave baseline"):
                dag.check_main(self.manifest, report)
            drift = ""
            report["C"]["status"] = "failed"
            with self.assertRaisesRegex(ValueError, "invalid verification"):
                dag.check_main(self.manifest, report)

    def test_dependencies_and_checks_cannot_be_dropped(self):
        for i, key, bad in [("A", "depends_on", []), ("B", "depends_on", ["0", "A"]),
                            ("F", "suites", []), ("E", "artifact_path", "../E.json"),
                            ("C", "owned_paths", self.nodes["A"]["owned_paths"])]:
            n = self.nodes[i]
            saved, n[key] = n[key], bad
            with self.assertRaises(ValueError):
                dag.validate(self.manifest)
            n[key] = saved
        for i, n in self.nodes.items():
            if i != "H":
                cmds = [cmd for cmd, _ in dag.commands(n)]
                self.assertIn(dag.TSC, cmds)
                self.assertTrue(any(cmd.startswith(dag.VITEST) for cmd in cmds))
        self.manifest["manual"][0]["status"] = "verified"
        with self.assertRaises(ValueError):
            dag.validate(self.manifest)

    def test_fanout(self):
        barrier = threading.Barrier(8, timeout=5)

        def execute(n, deps):
            if n["id"] != "0":
                self.assertEqual(deps, {"0": "0"})
                barrier.wait()
            return n["id"]

        self.assertEqual(set(dag.schedule(self.nodes, 8, execute)), set(self.nodes))

    def test_gates(self):
        for url in ["", "postgres://127.0.0.1:5432/prod",
                    "postgres://remote:5432/test_social_q",
                    "postgres://127.0.0.1:5432/test_social_q?host=remote"]:
            with patch.dict(os.environ, {"TEST_DATABASE_URL_UNPOOLED": url}):
                with self.assertRaises(ValueError):
                    dag.control_url()
        r = dag.run_node(self.nodes["A"], {"0": {"status": "failed"}},
                         SimpleNamespace(prs={}, baseline="unused"))
        self.assertEqual(r["status"], "blocked")
        self.assertIn("0", r["blockers"][0])

    def test_vitest_requires_all_suites_and_no_skips(self):
        row = dict(status="passed")
        data = dict(testResults=[dict(name="/path/src/social.test.ts", assertionResults=[row])])
        self.assertEqual(dag.check_tests(data, ["src/social.test.ts"]), 1)
        with self.assertRaises(ValueError):
            dag.check_tests(data, ["missing.test.ts"])
        with self.assertRaises(ValueError):
            dag.check_tests(data, ["src/social.test.t"])
        for status in ("skipped", "todo", "failed"):
            row["status"] = status
            with self.assertRaises(ValueError):
                dag.check_tests(data, ["src/social.test.ts"])

    def test_only_additive_outbound_migration(self):
        sql = "apps/web/drizzle/0062_linkedin_outbound.sql"
        old = [{"idx": 0, "tag": "0061_social", "when": 1}]
        new = old + [{"idx": 1, "tag": "0062_linkedin_outbound", "when": 2}]
        files = [sql, dag.JOURNAL, dag.SNAPSHOT]

        def check(entries, existing=""):
            with patch.object(dag, "git", side_effect=[
                    json.dumps({"entries": old}), json.dumps({"entries": entries}), existing]):
                dag.check_content(None, self.nodes["E"], "base", "head", files)

        check(new)
        for changed in ([], new[1:], [dict(old[0], when=0), new[1]],
                        [old[0], dict(new[1], idx=2)], [old[0], dict(new[1], when=1)]):
            with self.assertRaises(ValueError):
                check(changed)
        with self.assertRaises(ValueError):
            check(new, sql)
        files.remove(dag.SNAPSHOT)
        with self.assertRaises(ValueError):
            check(new)

    def test_retry_resume_corruption_and_downstream_invalidation(self):
        with TemporaryDirectory(dir=dag.ROOT.parent) as directory:
            root = Path(directory)
            tree = root / "B"
            tree.mkdir()
            node = dict(self.nodes["B"], owned_paths=["relay.ts"], suites=[])
            dag.git(tree, "init", "-b", node["branch"])
            dag.git(tree, "config", "user.name", "Test")
            dag.git(tree, "config", "user.email", "test@example.org")
            dag.git(tree, "commit", "--allow-empty", "-m", "base")
            args = SimpleNamespace(trees=root, state=root / "state", worker=None, prs={},
                                   baseline=dag.git(tree, "rev-parse", "HEAD"))
            (tree / "relay.ts").write_text("test")
            dag.git(tree, "add", ".")
            dag.git(tree, "commit", "-m", "test")
            deps = {"0": dict(status="verified", input_hash="v1")}
            marker = root / "ready"
            mock = patch.object(dag, "commands", return_value=[(f"test -f '{marker}'", None)])
            mock.start()
            self.addCleanup(mock.stop)
            failed = dag.run_node(node, deps, args)
            self.assertEqual(failed["status"], "failed")
            marker.touch()
            passed = dag.run_node(node, deps, args)
            self.assertEqual(passed["status"], "verified")
            self.assertEqual(passed["input_hash"], failed["input_hash"])
            marker.unlink()
            self.assertEqual(dag.run_node(node, deps, args), passed)
            args.prs["B"] = "https://github.com/f1shyfang/pitstop/pull/123"
            linked = dag.run_node(node, deps, args)
            self.assertEqual(linked["pr_url"], args.prs["B"])
            self.assertEqual(linked["input_hash"], passed["input_hash"])
            newer = dag.run_node(node, {"0": dict(status="verified", input_hash="v2")}, args)
            self.assertNotEqual(passed["input_hash"], newer["input_hash"])
            self.assertEqual(newer["status"], "failed")
            path = args.state / "B" / passed["input_hash"] / "B.json"
            path.write_text(json.dumps(dict(passed, touched_files=["pnpm-lock.yaml"])))
            self.assertEqual(dag.run_node(node, deps, args)["status"], "failed")
            (tree / "unowned").touch()
            self.assertEqual(dag.run_node(node, deps, args)["status"], "blocked")


if __name__ == "__main__":
    unittest.main()
