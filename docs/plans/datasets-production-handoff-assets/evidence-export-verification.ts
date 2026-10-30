import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { datasetService } from "/app/apps/web/src/lib/dataset-composition";

(async () => {
  const s = datasetService(true),
    w = "90d55698-27d2-4f91-9b00-9925723ad2b6",
    id = "9390effd-960d-4b65-8b08-c8af2e0d04ab";
  const [m] = await s.db.query(
      "SELECT user_id FROM dataset_memberships WHERE workspace_id=$1 AND enabled AND role='administrator' LIMIT 1",
      [w],
    ),
    user = String(m.user_id);
  for (let i = 0; i < 150; i++) {
    const posts = await s.db.query(
      "SELECT p.id,r.state FROM dataset_posts p JOIN dataset_revisions r ON r.id=p.current_revision_id JOIN dataset_evidence e ON e.post_id=p.id WHERE e.recording_id=$1",
      [id],
    );
    if (posts.length && posts.every((p) => p.state === "approved")) {
      const r = await s.record(id);
      assert.ok(r.frames.length);
      const jpg = await s.stream(user, "evidence", id, null, r.frames[0].id);
      assert.equal(jpg.type, "image/jpeg");
      assert.ok((await new Response(jpg.body).arrayBuffer()).byteLength > 0);
      const clip = await s.stream(user, "evidence", id, "bytes=0-127");
      assert.equal(
        (await new Response(clip.body).arrayBuffer()).byteLength,
        128,
      );
      const out = await s.createExport(
        user,
        { workspaceId: w, format: "jsonl", filters: {} },
        randomUUID(),
      );
      for (let n = 0; n < 40; n++) {
        const [e] = await s.db.query(
          "SELECT status FROM dataset_exports WHERE id=$1",
          [out.id],
        );
        if (e.status === "ready") {
          const stream = await s.stream(user, "export", String(out.id), null);
          const text = await new Response(stream.body).text();
          assert.ok(text.includes(String(posts[0].id)));
          JSON.parse(text.trim().split("\n")[0]);
          console.log("E2E_EVIDENCE_RANGE_EXPORT_PASSED", out.id);
          process.exit(0);
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
      throw new Error("Export did not finish");
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("Approved synthetic fixture unavailable");
})().catch((e) => {
  console.error("DATASET_EXPORT_E2E_FAILED", e.code ?? e.name, e.message);
  process.exit(1);
});
