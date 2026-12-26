import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import run_pitstop_dag as dag


class PilotChecks(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((dag.HERE / "manifest.json").read_text())
        self.plan = json.loads((dag.HERE / "pilots.json").read_text())

    def test_checkpoint(self):
        dag.validate_pilots(self.manifest, self.plan)
        self.plan["tracks"].pop()
        with self.assertRaisesRegex(ValueError, "inputs"):
            dag.validate_pilots(self.manifest, self.plan)

    def test_no_spend_or_release_even_after_rehash(self):
        for key in ("brand_only", "rag", "live_spend"):
            plan = {**self.plan, key: True}
            plan.pop("input_hash")
            plan["input_hash"] = dag.digest(plan)
            with self.assertRaisesRegex(ValueError, "controls"):
                dag.validate_pilots(self.manifest, plan)

    def test_stale_base(self):
        with self.assertRaisesRegex(ValueError, "main advanced"):
            dag.check_pilots(self.manifest, self.plan, "0" * 40)

    def test_isolated_index_and_drift(self):
        with TemporaryDirectory() as folder, patch.object(dag, "ROOT", Path(folder)):
            def git(*args):
                return dag.git(dag.ROOT, *args)

            def commit(name):
                (dag.ROOT / name).write_text("sample")
                git("add", name)
                git("-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                    "commit", "-qm", "fixture")
                return git("rev-parse", "HEAD")

            def run(base, head, tree):
                plan = dict(main=base, tracks=[dict(self.plan["tracks"][0], head=head)],
                            tree=tree, brand_only=False, rag=False, live_spend=False)
                plan["input_hash"] = dag.digest(plan)
                return dag.check_pilots(dict(self.manifest, baseline=base), plan, base)

            git("init", "-q")
            base = commit("base")
            head = commit("feature")
            tree = git("write-tree")
            forbidden = commit("pnpm-lock.yaml")
            (dag.ROOT / "feature").write_text("local edits")
            git("add", "feature")
            index = git("write-tree")
            self.assertEqual(run(base, head, tree)["status"], "review_only")
            with self.assertRaisesRegex(ValueError, "differs"):
                run(base, head, index)
            with self.assertRaisesRegex(ValueError, "reserved"):
                run(base, forbidden, index)
            self.assertEqual(git("write-tree"), index)
            self.assertEqual((dag.ROOT / "feature").read_text(), "local edits")
