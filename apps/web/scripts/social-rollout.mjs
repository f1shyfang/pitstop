import { createPublicKey, randomUUID, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { z } from "zod";

const scope = z
  .strictObject({
    workspace: z.uuid(),
    deployment: z.string().regex(/^[\w./:-]{1,200}$/),
    reviewer: z.uuid(),
    mode: z.enum(["brand_only", "rag", "both"]),
    action: z.enum(["stop", "enable", "transfer"]),
  })
  .refine((s) =>
    s.mode === "both" ? s.action !== "enable" : s.action !== "transfer",
  );
const modes = { brand_only: z.boolean(), rag: z.boolean() };
const plan = z.strictObject({
  purpose: z.literal("social-rollout-v1"),
  id: z.uuid(),
  scope,
  issuedAt: z.int().positive(),
  previous: z
    .strictObject({
      ...modes,
      deployment: z.string().regex(/^[\w./:-]{1,200}$/),
      by: z.uuid(),
      at: z.string(),
    })
    .nullable(),
  next: z.strictObject(modes),
});
const approval = z.strictObject({
  plan,
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
});

function check(value) {
  if (!value) throw new Error("Rollout change refused");
}

// A protected release job supplies the verification key and DB connection.
// The signed artifact and CLI cannot choose either of them.
function verifyApproval(raw, env) {
  const { plan: change, signature } = approval.parse(JSON.parse(raw));
  const key = createPublicKey(env.SOCIAL_ROLLOUT_PUBLIC_KEY);
  check(
    key.asymmetricKeyType === "ed25519" &&
      verify(
        null,
        Buffer.from(JSON.stringify(change)),
        key,
        Buffer.from(signature, "base64"),
      ),
  );
  return change;
}

export async function run(args, env, read = () => readFileSync(0, "utf8")) {
  const [workspace, deployment, reviewer, mode, action, flag] = args;
  check(args.length === 5 || (args.length === 6 && flag === "--apply"));
  const request = scope.parse({
    workspace,
    deployment,
    reviewer,
    mode,
    action,
  });
  check(deployment === env.SOCIAL_DEPLOYMENT_ID && env.DATABASE_URL_UNPOOLED);
  const signed = flag ? verifyApproval(read(), env) : null;
  if (signed) check(JSON.stringify(signed.scope) === JSON.stringify(request));
  const db = postgres(env.DATABASE_URL_UNPOOLED, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
    onnotice: () => {},
  });
  try {
    return await db.begin(signed ? "read write" : "read only", async (sql) => {
      await sql`set local lock_timeout = '5s'`;
      // Serialize even first insertion. Stopping must work after unbinding.
      const [owner] = await sql`select w.id from identity_workspaces w
        join identity_memberships m on m.workspace_id=w.id and m.user_id=w.owner_user_id
        where w.id=${workspace} and w.owner_user_id=${reviewer}
        ${signed ? sql`for update of w,m` : sql``}`;
      check(owner);
      const [row] = await sql`select deployment_id,brand_only,rag,approved_by,
        (extract(epoch from approved_at)*1000000)::bigint::text as at
        from creative_social_rollouts where workspace_id=${workspace}
        ${signed ? sql`for update` : sql``}`;
      if (action === "transfer")
        check(
          row &&
            row.deployment_id !== deployment &&
            !row.brand_only &&
            !row.rag,
        );
      else check(!row || row.deployment_id === deployment);
      const previous = row
        ? {
            brand_only: row.brand_only,
            rag: row.rag,
            deployment: row.deployment_id,
            by: row.approved_by,
            at: row.at,
          }
        : null;
      const [{ now, micros }] =
        await sql`select floor(n/1000)::bigint::text as now,n::bigint::text as micros from (select extract(epoch from clock_timestamp())*1000000 as n) t`;
      // A single-mode change must not make a future-dated sibling active.
      if (previous && mode !== "both")
        check(BigInt(previous.at) <= BigInt(micros));
      const next = {
        brand_only: row?.brand_only ?? false,
        rag: row?.rag ?? false,
      };
      if (mode === "both") next.brand_only = next.rag = false;
      else next[mode] = action === "enable";
      const change = plan.parse({
        purpose: "social-rollout-v1",
        id: signed?.id ?? randomUUID(),
        scope: request,
        issuedAt: signed?.issuedAt ?? Number(now),
        previous,
        next,
      });
      if (!signed) return change;
      const age = Number(now) - signed.issuedAt;
      check(
        age >= 0 &&
          age < 300000 &&
          JSON.stringify(change) === JSON.stringify(signed),
      );
      // A unique audit ID fences reuse of the same approval.
      // Missing-row races abort via the PK, never overwrite a competing insert.
      const written = row
        ? await sql`update creative_social_rollouts
        set deployment_id=${deployment},brand_only=${next.brand_only},rag=${next.rag},approved_by=${reviewer},approved_at=clock_timestamp()
        where workspace_id=${workspace} and deployment_id=${row.deployment_id}`
        : await sql`insert into creative_social_rollouts(workspace_id,deployment_id,brand_only,rag,approved_by,approved_at)
        values(${workspace},${deployment},${next.brand_only},${next.rag},${reviewer},clock_timestamp())`;
      check(written.count === 1);
      // Health checks compare their start time with this audit event. Copy
      // the exact post-lock approval time without rounding to JS milliseconds.
      await sql`insert into identity_audit_events(id,workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata,created_at)
        values(${signed.id},${workspace},${reviewer},'user','creative.social_rollout.changed','workspace',${workspace},
        ${sql.json({ deployment, mode, action, issuedAt: signed.issuedAt, previous, next })},
        (select approved_at from creative_social_rollouts where workspace_id=${workspace}))`;
      return { applied: signed.id, scope: request, next };
    });
  } finally {
    await db.end();
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    process.stdout.write(
      `${JSON.stringify(await run(process.argv.slice(2), process.env))}\n`,
    );
  } catch {
    process.stderr.write(
      "Social rollout refused. Check scope, owner, deployment, current state and fresh release approval.\n",
    );
    process.exitCode = 1;
  }
}
