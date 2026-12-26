import json
import os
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
        dag.check_paths(self.nodes["E"], ["apps/web/drizzle/0060_example.sql"])

    def test_dependencies_and_checks_cannot_be_dropped(self):
        for i, key, bad in [("J", "depends_on", ["D", "E"]), ("B", "depends_on", ["freeze", "B"]),
                            ("F", "verify_cmd", "true"), ("I", "artifact_path", "../I.json")]:
            n = self.nodes[i]
            saved, n[key] = n[key], bad
            with self.assertRaises(ValueError):
                dag.validate(self.manifest)
            n[key] = saved

    def test_fanout_and_join(self):
        barrier = threading.Barrier(2, timeout=5)

        def execute(n, deps):
            if n["id"] in ("D", "E"):
                barrier.wait()
            if n["id"] == "J":
                self.assertEqual(set(deps), set("DEF"))
            return n["id"]

        self.assertEqual(set(dag.schedule(self.nodes, 4, execute)), set(self.nodes))

    def test_gates(self):
        with patch.dict(os.environ, {"TEST_DATABASE_URL": "postgres://localhost/slowlane_test_meta"}):
            with self.assertRaisesRegex(ValueError, "fixture"):
                dag.prerequisites("G", SimpleNamespace(fixtures=None))
        with patch.dict(os.environ, {"TEST_DATABASE_URL": "postgres://localhost/production"}):
            with self.assertRaises(ValueError):
                dag.prerequisites("F", None)
        r = dag.run_node(self.nodes["J"], {"F": {"status": "failed"}},
                         SimpleNamespace(prs={}, baseline="unused"))
        self.assertEqual(r["status"], "blocked")
        self.assertIn("F", r["blockers"][0])

    def test_native_gate_ignores_portable_passes_and_rejects_skips(self):
        cases = [dict(fullName=f"Advertising Meta native acceptance {j}", status="passed")
                 for j in range(7)]
        data = dict(testResults=[dict(name="meta.postgres.integration.test.ts",
                                     assertionResults=cases)])
        dag.check_native("G", data)
        for change in ({"status": "todo"}, {"status": "skipped"}, {"fullName": "portable"}):
            original = cases[0].copy()
            cases[0].update(change)
            with self.assertRaises(ValueError):
                dag.check_native("G", data)
            cases[0] = original

    def test_main_must_contain_verified_files(self):
        deps = {i: dict(status="verified", head=i, touched_files=[i + ".ts"]) for i in "DEF"}
        with patch.object(dag, "git", side_effect=["main", "", "E.ts"]):
            with self.assertRaisesRegex(ValueError, "E:"):
                dag.integration_base(deps)
        with patch.object(dag, "git", side_effect=["main", "", "", ""]):
            self.assertEqual(dag.integration_base(deps), "main")

    def test_retry_resume_corruption_and_downstream_invalidation(self):
        with TemporaryDirectory(dir=dag.ROOT.parent) as directory:
            root = Path(directory)
            tree = root / "B"
            tree.mkdir()
            node = dict(self.nodes["B"], owned_paths=["relay.ts"], verify_cmd="true")
            dag.git(tree, "init", "-b", node["branch"])
            dag.git(tree, "config", "user.name", "Test")
            dag.git(tree, "config", "user.email", "test@example.org")
            dag.git(tree, "commit", "--allow-empty", "-m", "base")
            args = SimpleNamespace(trees=root, state=root / "state", worker=None, prs={},
                                   baseline=dag.git(tree, "rev-parse", "HEAD"))
            (tree / "relay.ts").write_text("test")
            dag.git(tree, "add", ".")
            dag.git(tree, "commit", "-m", "test")
            deps = {"freeze": dict(status="verified", artifact_hash="v1")}
            marker = root / "ready"
            node["verify_cmd"] = f"test -f '{marker}'"
            failed = dag.run_node(node, deps, args)
            self.assertEqual(failed["status"], "failed")
            marker.touch()
            passed = dag.run_node(node, deps, args)
            self.assertEqual(passed["status"], "verified")
            self.assertEqual(passed["input_hash"], failed["input_hash"])
            marker.unlink()
            self.assertEqual(dag.run_node(node, deps, args), passed)
            newer = dag.run_node(node, {"freeze": dict(status="verified", artifact_hash="v2")}, args)
            self.assertNotEqual(passed["input_hash"], newer["input_hash"])
            self.assertEqual(newer["status"], "failed")
            path = args.state / "B" / passed["input_hash"] / "B.json"
            path.write_text(json.dumps(dict(passed, touched_files=["pnpm-lock.yaml"])))
            self.assertEqual(dag.run_node(node, deps, args)["status"], "failed")
            (tree / "unowned").touch()
            self.assertEqual(dag.run_node(node, deps, args)["status"], "blocked")


if __name__ == "__main__":
    unittest.main()
