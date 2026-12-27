import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import run_pitstop_dag as dag


def rehash(plan):
    plan.pop("input_hash", None)
    plan["input_hash"] = dag.digest(plan)
    return plan


class PilotChecks(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((dag.HERE / "manifest.json").read_text())
        self.plan = json.loads((dag.HERE / "pilots.json").read_text())

    def test_checkpoint(self):
        dag.validate_pilots(self.manifest, self.plan)
        report = json.loads((dag.HERE / "checkpoint.json").read_text())
        self.assertEqual(report["pilot_input_hash"], self.plan["input_hash"])
        self.plan["tracks"].pop()
        with self.assertRaisesRegex(ValueError, "inputs"):
            dag.validate_pilots(self.manifest, self.plan)

    def test_no_spend_or_release_even_after_rehash(self):
        for key in ("brand_only", "rag", "live_spend"):
            with self.assertRaisesRegex(ValueError, "controls"):
                dag.validate_pilots(self.manifest, rehash({**self.plan, key: True}))

    def test_evidence_must_match_even_after_rehash(self):
        with self.assertRaisesRegex(ValueError, "evidence"):
            dag.validate_pilots(self.manifest, rehash({**self.plan, "evidence_sha256": "0" * 64}))

    def test_stale_base(self):
        with self.assertRaisesRegex(ValueError, "stale"):
            dag.validate_pilots(self.manifest, rehash({**self.plan, "main": "0" * 40}))


class MergeChecks(unittest.TestCase):
    def git(self, *args):
        return dag.git(dag.ROOT, *args)

    def commit(self, path, text="sample"):
        file = dag.ROOT / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
        self.git("add", path)
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def merge(self, parent, head, tree=None):
        return self.git("commit-tree", tree or self.git("merge-tree", "--write-tree", parent, head),
                        "-p", parent, "-p", head, "-m", "merge")

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = patch.object(dag, "ROOT", Path(temp.name))
        root.start()
        self.addCleanup(root.stop)
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        self.base = self.commit("base")
        self.head = self.commit("feature")
        self.product = self.merge(self.base, self.head)

    def run_check(self, head=None, merge=None, main=None, tree=None):
        merge = merge or self.product
        row = dict(head=head or self.head, merge=merge, branch="MichaelF/pilot-example",
                   pr_url="https://github.com/f1shyfang/pitstop/pull/1")
        plan = dict(base=self.base, main=merge, tracks=[row], evidence_sha256=dag.evidence_hash(),
                    brand_only=False, rag=False,
                    live_spend=False, tree=tree or self.git("rev-parse", merge + "^{tree}"))
        return dag.check_pilots(dict(wave_baseline=self.base, baseline=merge),
                                rehash(plan), main or merge)

    def test_index_is_untouched_and_tree_is_reproduced(self):
        (dag.ROOT / "feature").write_text("local edits")
        self.git("add", "feature")
        index = self.git("write-tree")
        self.assertEqual(self.run_check()["status"], "integrated")
        with self.assertRaisesRegex(ValueError, "differs"):
            self.run_check(tree=index)
        self.assertEqual(self.git("write-tree"), index)
        self.assertEqual((dag.ROOT / "feature").read_text(), "local edits")

    def test_wrong_head_or_modified_merge_tree(self):
        with self.assertRaisesRegex(ValueError, "order or head"):
            self.run_check(head=self.base)
        wrong = self.merge(self.base, self.head, self.git("rev-parse", self.base + "^{tree}"))
        with self.assertRaisesRegex(ValueError, "merge differs"):
            self.run_check(merge=wrong)

    def test_reserved_paths_even_with_valid_merge(self):
        for path in ("pnpm-lock.yaml", dag.JOURNAL, "apps/web/drizzle/0063_new.sql",
                     "apps/web/src/modules/creative/social-posts/domain/contracts.ts"):
            self.git("checkout", "-q", "--detach", self.head)
            head = self.commit(path)
            with self.assertRaisesRegex(ValueError, "reserved"):
                self.run_check(head, self.merge(self.base, head))

    def test_upstream_contract_does_not_unlock_later_edits(self):
        head = self.commit(dag.SOCIAL_CONTRACT)
        upstream = self.merge(self.product, head)
        receipt = dict(commit=upstream, blob=self.git("rev-parse", head + ":" + dag.SOCIAL_CONTRACT),
                       pr_url="https://github.com/f1shyfang/pitstop/pull/243")
        dag.check_upstream_contract(self.base, upstream, receipt)
        with self.assertRaisesRegex(ValueError, "differs"):
            dag.check_upstream_contract(self.base, upstream, dict(receipt, blob="0" * 40))
        self.git("checkout", "-q", "--detach", upstream)
        with self.assertRaisesRegex(ValueError, "reserved"):
            dag.check_upstream_contract(self.base, self.commit(dag.SOCIAL_CONTRACT, "drift"), receipt)

    def test_successor_blob_and_scope(self):
        head = self.commit("base", "reviewed")
        expected = {"base": self.git("rev-parse", head + ":base")}
        self.assertEqual(dag.successors(self.base, head, ["base"]), expected)
        changed = self.commit("base", "other")
        self.assertNotEqual(dag.successors(self.base, changed, ["base"]), expected)

    def test_only_coordinator_can_follow(self):
        with patch.object(dag, "COORDINATOR", {"scripts/workflow/README.md"}):
            head = self.commit("scripts/workflow/README.md")
            main = self.merge(self.product, head)
            self.assertEqual(self.run_check(main=main)["main"], main)
            extra = self.commit("scripts/workflow/staging.md")
            with self.assertRaisesRegex(ValueError, "advanced"):
                self.run_check(main=self.merge(self.product, extra))
            with self.assertRaisesRegex(ValueError, "advanced"):
                self.run_check(main=self.merge(main, extra))
