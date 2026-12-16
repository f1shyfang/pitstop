import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { sharedCreativeIdentity } from "../infrastructure/shared-identity";
import {
  createCreativeCollectionHandlers,
  createCreativeVariantHandler,
} from "./creative-handlers";
import { MEDIA_SELECTION_MAX_BYTES } from "./http-utils";

const origin = "https://test.invalid";
afterEach(() => vi.unstubAllEnvs());
function mutation(body: string, size: number | null, from = origin) {
  return new Request(origin + "/creative", {
    method: "POST",
    body,
    headers: {
      origin: from,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...(size === null ? {} : { "content-length": String(size) }),
    },
  });
}

import { createGenerationHandlers } from "./generation-handlers";

it.each(["variant", "quote", "retry"])(
  "allows bounded full media selections through %s parsing and keeps the membership gate",
  async (operation) => {
    vi.stubEnv("APP_ORIGIN", origin);
    const denied = vi.fn(async () => {
      throw new IdentityError("FORBIDDEN", "No current membership.");
    });
    const identity = {
      guardMutation: sharedCreativeIdentity.guardMutation,
      withWorkspaceRead: denied,
      withWorkspaceMutation: denied,
    };
    const services = { identity, service: {} as never };
    const creativeId = randomUUID();
    const jobId = randomUUID();
    const sets = Array.from({ length: 10 }, () => ({
      setId: randomUUID(),
      version: 1,
      members: Array.from({ length: 100 }, () => ({
        assetId: randomUUID(),
        version: 1,
      })),
    }));
    const prompt = "A".repeat(1000);
    const input = {
      formatKey: "slideshow",
      modeKey: "slideshow",
      prompt,
      sets,
    };
    const valid =
      operation === "variant"
        ? { input, script: prompt }
        : { ...input, operation: "video", model: "test" };
    const send = (body: string, size: number | null = null, from = origin) => {
      const request = mutation(body, size, from);
      if (operation === "variant")
        return createCreativeVariantHandler(services).POST(request, {
          params: Promise.resolve({ creativeId }),
        });
      const handler = createGenerationHandlers(services);
      return operation === "quote"
        ? handler.POSTQuote(request)
        : handler.POSTRetryJob(request, { params: Promise.resolve({ jobId }) });
    };
    const body = JSON.stringify(valid);
    expect(Buffer.byteLength(body)).toBeGreaterThan(64_000);
    expect((await send(body)).status).toBe(403);
    expect(denied).toHaveBeenCalledTimes(1);
    expect((await send(body, Buffer.byteLength(body))).status).toBe(403);
    expect(denied).toHaveBeenCalledTimes(2);
    const atLimit =
      body + " ".repeat(MEDIA_SELECTION_MAX_BYTES - Buffer.byteLength(body));
    expect((await send(atLimit, MEDIA_SELECTION_MAX_BYTES)).status).toBe(403);
    expect(denied).toHaveBeenCalledTimes(3);
    const tooLarge = atLimit + " ";
    expect((await send(tooLarge, MEDIA_SELECTION_MAX_BYTES + 1)).status).toBe(
      413,
    );
    expect((await send(tooLarge)).status).toBe(400);
    expect((await send(tooLarge, 1)).status).toBe(400);
    expect(
      (await send(body, Buffer.byteLength(body), "https://different.invalid"))
        .status,
    ).toBe(403);
    expect(denied).toHaveBeenCalledTimes(3);
  },
);

it("keeps the ordinary JSON limit for parent creation", async () => {
  vi.stubEnv("APP_ORIGIN", origin);
  const denied = vi.fn(async () => {
    throw new IdentityError("FORBIDDEN", "No current membership.");
  });
  const handler = createCreativeCollectionHandlers({
    identity: {
      guardMutation: sharedCreativeIdentity.guardMutation,
      withWorkspaceRead: denied,
      withWorkspaceMutation: denied,
    },
    service: {} as never,
  });
  const body = JSON.stringify({
    title: "A draft",
    formatKey: "slideshow",
    modeKey: "slideshow",
  }).padEnd(16_385);
  expect(
    (await handler.POST(mutation(body, Buffer.byteLength(body)))).status,
  ).toBe(413);
  expect(denied).not.toHaveBeenCalled();
});
it("passes a real 20kB slide composition to membership with and without a size header", async () => {
  vi.stubEnv("APP_ORIGIN", origin);
  const denied = vi.fn(async () => {
    throw new IdentityError("FORBIDDEN", "No current membership.");
  });
  const handler = createCreativeVariantHandler({
    identity: {
      guardMutation: sharedCreativeIdentity.guardMutation,
      withWorkspaceRead: denied,
      withWorkspaceMutation: denied,
    },
    service: {} as never,
  });
  const media = Array.from({ length: 4 }, () => ({
    assetId: randomUUID(),
    version: 1,
  }));
  const input = {
    formatKey: "slideshow",
    modeKey: "slideshow",
    media,
    slideComposition: {
      version: 1,
      slides: media.map((ref) => ({ media: ref, text: "日".repeat(1700) })),
    },
  };
  const body = JSON.stringify({ input });
  const bytes = Buffer.byteLength(body);
  expect(body.length).toBeLessThan(16_384);
  expect(bytes).toBeGreaterThan(20_000);
  for (const length of [null, bytes]) {
    expect(
      (
        await handler.POST(mutation(body, length), {
          params: Promise.resolve({ creativeId: randomUUID() }),
        })
      ).status,
    ).toBe(403);
  }
  expect(denied).toHaveBeenCalledTimes(2);
});
