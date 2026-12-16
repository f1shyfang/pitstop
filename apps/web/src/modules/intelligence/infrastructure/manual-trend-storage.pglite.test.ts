import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

const migration = (tag: string) =>
  readFile(resolve("drizzle", tag + ".sql"), "utf8");

// Isolate the affected tables and the existing provenance and erasure guards.
// Native integration exercises the full prior journal and current migrator.
async function priorSchema(db: PGlite) {
  await db.exec(
    "CREATE TABLE users(id uuid PRIMARY KEY); CREATE TABLE identity_workspaces(id uuid PRIMARY KEY)",
  );
  await db.exec(await migration("0004_intelligence"));
  for (const statement of (
    await migration("0023_pilot_research_protocol")
  ).split("--> statement-breakpoint")) {
    if (
      statement.includes(
        'ALTER TABLE "intelligence_evidence_revisions" ADD COLUMN "source_class"',
      ) ||
      statement.includes(
        'ADD CONSTRAINT "intelligence_revision_source_class_ck"',
      ) ||
      statement.includes(
        "CREATE FUNCTION public.intelligence_guard_revision_source_class()",
      ) ||
      statement.includes(
        "CREATE TRIGGER intelligence_revision_source_class_guard",
      )
    )
      await db.exec(statement);
  }
  await db.exec(await migration("0047_intelligence_erasure_suppression"));
}

const period = {
  start: "2026-01-05T12:15:00.123Z",
  end: "2026-01-19T16:05:00.000Z",
  limits: "Small sample from one store",
};

async function upgrade(db: PGlite) {
  await db.exec(await migration("0059_private_research_observations"));
}

it("preserves incomplete historical claims but refuses new unbounded manual trend records and acceptance", async () => {
  const db = new PGlite();
  try {
    await priorSchema(db);
    const workspace = randomUUID(),
      evidence = randomUUID(),
      idea = randomUUID();
    await db.query("INSERT INTO identity_workspaces VALUES($1)", [workspace]);
    await db.query(
      "INSERT INTO intelligence_evidence(workspace_id,id,kind,origin) VALUES($1,$2,'trend_source','manual')",
      [workspace, evidence],
    );
    const oldRevision = (revision: number) =>
      db.query(
        "INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,source_class,origin,excerpt) VALUES($1,$2,$3,'manual_observation','manual','Historical unverified observation')",
        [workspace, evidence, revision],
      );
    await oldRevision(1);
    const oldInsight = (id: string) =>
      db.query(
        "INSERT INTO intelligence_insights(workspace_id,id,kind,title,body,derivation) VALUES($1,$2,'trend','Original','Unverified hypothesis','manual')",
        [workspace, id],
      );
    await oldInsight(idea);
    await upgrade(db);
    expect(
      (
        await db.query(
          "SELECT title,body,status,version FROM intelligence_insights WHERE id=$1",
          [idea],
        )
      ).rows,
    ).toEqual([
      {
        title: "Original",
        body: "Unverified hypothesis",
        status: "draft",
        version: 1,
      },
    ]);
    await expect.soft(oldRevision(2)).rejects.toMatchObject({ code: "23514" });
    await expect
      .soft(oldInsight(randomUUID()))
      .rejects.toMatchObject({ code: "23514" });
    await expect(
      db.query(
        "UPDATE intelligence_insights SET status='accepted' WHERE id=$1",
        [idea],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    expect(
      (
        await db.query(
          "SELECT window_start,window_end,limitations FROM intelligence_evidence_revisions WHERE evidence_id=$1",
          [evidence],
        )
      ).rows,
    ).toEqual([{ window_start: null, window_end: null, limitations: null }]);
    // Historical rows can still be archived or corrected through an explicit draft edit.
    await db.query(
      "UPDATE intelligence_insights SET status='stale' WHERE id=$1",
      [idea],
    );
    await db.query(
      "UPDATE intelligence_insights SET status='draft',window_start=$2,window_end=$3,limitations=$4,method='interviews',sample_count=3,version=version+1 WHERE id=$1",
      [idea, period.start, period.end, period.limits],
    );
    await db.query(
      "UPDATE intelligence_insights SET status='accepted',version=version+1 WHERE id=$1",
      [idea],
    );
    await expect(
      db.query("UPDATE intelligence_insights SET sample_count=0 WHERE id=$1", [
        idea,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.query(
        "UPDATE intelligence_insights SET status='redacted' WHERE id=$1",
        [idea],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await db.query(
      "UPDATE intelligence_insights SET status='redacted',title='Redacted',body='',window_start=NULL,window_end=NULL,limitations=NULL,method=NULL,sample_count=NULL WHERE id=$1",
      [idea],
    );
    await expect(
      db.query("UPDATE intelligence_insights SET method='leaked' WHERE id=$1", [
        idea,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  } finally {
    await db.close();
  }
}, 60000);

it("validates the exact window, keeps accepted observation metadata immutable and preserves provider discovery", async () => {
  const db = new PGlite();
  try {
    await priorSchema(db);
    await upgrade(db);
    const workspace = randomUUID(),
      observation = randomUUID(),
      provider = randomUUID();
    await db.query("INSERT INTO identity_workspaces VALUES($1)", [workspace]);
    await db.query(
      "INSERT INTO intelligence_evidence(workspace_id,id,kind,origin) VALUES($1,$2,'trend_source','manual'),($1,$3,'trend_source','provider')",
      [workspace, observation, provider],
    );
    await db.query(
      "INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,source_class,origin,excerpt,provider,provider_version) VALUES($1,$2,1,'discovered_source','provider','Provider source','tavily','fixture-v1')",
      [workspace, provider],
    );
    const add = (
      start: string | null,
      end: string | null,
      limitations: string | null,
    ) =>
      db.query(
        "INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,source_class,origin,excerpt,window_start,window_end,limitations) VALUES($1,$2,1,'manual_observation','manual','Private source',$3,$4,$5)",
        [workspace, observation, start, end, limitations],
      );
    for (const [start, end, limits] of [
      [period.start, null, period.limits],
      [null, period.end, period.limits],
      [period.end, period.start, period.limits],
      [period.start, period.end, null],
      [period.start, period.end, "  "],
      [period.start, period.end, "\t"],
      ["-infinity", period.end, period.limits],
      [period.start, "infinity", period.limits],
      [period.start, "9999-01-01T00:00:00.000Z", period.limits],
    ]) {
      await expect(add(start, end, limits)).rejects.toMatchObject({
        code: "23514",
      });
    }
    await add(period.start, period.end, period.limits);
    await expect(
      db.query(
        "UPDATE intelligence_evidence_revisions SET limitations='Rewritten' WHERE evidence_id=$1",
        [observation],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.query(
        "UPDATE intelligence_evidence_revisions SET window_start=NULL,window_end=NULL,limitations=NULL WHERE evidence_id=$1",
        [observation],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    expect(
      (
        await db.query(
          "SELECT limitations FROM intelligence_evidence_revisions WHERE evidence_id=$1",
          [observation],
        )
      ).rows,
    ).toEqual([{ limitations: period.limits }]);
  } finally {
    await db.close();
  }
}, 60000);
