// Shared by the zero-spend rehearsal and the separately authorized X test.
// Only a real sign-in can establish membership. This module never fetches.
import { realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export function check(value: unknown): asserts value {
  if (!value) throw new Error("X pilot prerequisite failed.");
}

const uuid = z.uuid();
const subject = z.object({
  brandId: uuid,
  productId: uuid.nullable(),
  speakerId: z.string().min(1).max(200).nullable(),
});
export function target(env: Readonly<Record<string, string | undefined>>) {
  const host = env.VERIFY_SOCIAL_STAGE_HOST;
  const origin = env.VERIFY_SOCIAL_STAGE_ORIGIN;
  const name = env.VERIFY_SOCIAL_WORKSPACE_NAME;
  const tools = env.VERIFY_TOOLS_DIR;
  const directory = env.VERIFY_SOCIAL_EVIDENCE_DIR;
  const actorId = env.VERIFY_SOCIAL_ACTOR_ID;
  const workspaceId = env.VERIFY_SOCIAL_WORKSPACE_ID;
  const ids = subject.safeParse({
    brandId: env.VERIFY_SOCIAL_BRAND_ID,
    productId: env.VERIFY_SOCIAL_PRODUCT_ID ?? null,
    speakerId: env.VERIFY_SOCIAL_SPEAKER_ID ?? null,
  });
  check(
    host &&
      origin &&
      origin === `https://${host}` &&
      /(^|[.-])(stage|staging|preview|test)([.-]|$)/.test(host) &&
      /^[a-z0-9.-]+$/.test(host) &&
      new URL(origin).hostname === host &&
      name &&
      name.trim() === name &&
      tools &&
      isAbsolute(tools) &&
      directory &&
      isAbsolute(directory) &&
      actorId &&
      uuid.safeParse(actorId).success &&
      workspaceId &&
      uuid.safeParse(workspaceId).success &&
      ids.success,
  );
  return {
    origin,
    tools,
    directory,
    name,
    actorId,
    workspaceId,
    subject: ids.data,
  };
}
export type Target = ReturnType<typeof target>;

export function disabledTarget(
  env: Readonly<Record<string, string | undefined>>,
) {
  check(
    env.VERIFY_SOCIAL_BROWSER_MODE === "disabled" &&
      env.VERIFY_SOCIAL_SPEND_APPROVED === undefined &&
      env.VERIFY_SOCIAL_MAX_UNITS === undefined,
  );
  return target(env);
}

export async function evidencePath({
  directory,
  tools,
}: Pick<Target, "directory" | "tools">) {
  const root = await realpath(
    fileURLToPath(new URL("../../../../", import.meta.url)),
  );
  const parent = await realpath(dirname(directory));
  const info = await stat(parent);
  check(
    info.isDirectory() &&
      (info.mode & 0o077) === 0 &&
      info.uid === process.getuid?.(),
  );
  const output = resolve(parent, basename(directory));
  check(
    ![".", ".."].includes(basename(directory)) &&
      output !== root &&
      !output.startsWith(root + sep),
  );
  createRequire(join(tools, "package.json")).resolve("playwright");
  return output;
}

export function checkScope(raw: unknown, pin: Target) {
  const parsed = z
    .object({
      data: z.object({
        actor: z.object({ id: z.literal(pin.actorId) }),
        selectedWorkspaceId: z.literal(pin.workspaceId),
      }),
    })
    .safeParse(raw);
  check(parsed.success);
}
export function checkSelection(raw: unknown, pin: Target) {
  const parsed = z.object({ platform: z.literal("x"), subject }).safeParse(raw);
  check(
    parsed.success &&
      parsed.data.subject.brandId === pin.subject.brandId &&
      parsed.data.subject.productId === pin.subject.productId &&
      parsed.data.subject.speakerId === pin.subject.speakerId,
  );
}
export function checkQuotedBrief(
  raw: unknown,
  pin: Target,
  briefId: string,
  revision: string,
) {
  checkSelection(raw, pin);
  check(
    z
      .object({
        id: z.literal(briefId),
        revision: z.literal(revision),
        workspaceId: z.literal(pin.workspaceId),
      })
      .safeParse(raw).success,
  );
}

export function checkUnavailable(status: number, raw: unknown) {
  check(
    status === 503 &&
      z
        .object({
          available: z.literal(false),
          code: z.literal("FOUNDATION_UNAVAILABLE"),
          modes: z.array(z.never()).length(0),
        })
        .safeParse(raw).success,
  );
}
