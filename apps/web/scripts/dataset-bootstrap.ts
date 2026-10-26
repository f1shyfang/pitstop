import { randomUUID } from "node:crypto";
import { connect } from "@repo/datasets-infrastructure";
import { env } from "@repo/env/server";

const [userId, name] = process.argv.slice(2);
if (!userId?.match(/^user_[\w]+$/) || !name?.trim())
  throw new Error(
    "Usage: pnpm dataset:bootstrap <Clerk user_ID> <workspace name>",
  );
const connection = connect(env.DATABASE_URL_UNPOOLED ?? env.DATABASE_URL);
try {
  const workspaceId = randomUUID();
  await connection.db.transaction(async (db) => {
    await db.query("INSERT INTO dataset_workspaces(id,name) VALUES($1,$2)", [
      workspaceId,
      name,
    ]);
    await db.query(
      "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'administrator')",
      [workspaceId, userId],
    );
  });
  console.log(
    `Created dataset workspace ${workspaceId} with the specified administrator.`,
  );
} finally {
  await connection.close();
}
