import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { createCreativeVariantHandler } from "./creative-handlers";
import { createGenerationHandlers } from "./generation-handlers";

it.each(["initial", "variant", "quote", "retry"])(
  "allows bounded full media selections through %s parsing and keeps the membership gate",
  async (operation) => {
    const denied = vi.fn(async () => {
      throw new IdentityError("FORBIDDEN", "No current membership.");
    });
    const identity = {
      guardMutation: vi.fn(),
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
      operation === "initial"
        ? {
            creative: {
              title: "Initial",
              formatKey: "slideshow",
              modeKey: "slideshow",
            },
            input,
            script: prompt,
          }
        : operation === "variant"
          ? { input, script: prompt }
          : { ...input, operation: "video", model: "test" };
    const send = (body: string) => {
      const request = new Request("https://test.invalid/creative", {
        method: "POST",
        body,
      });
      if (operation === "initial")
        return createCreativeVariantHandler(services).POST(request);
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
    expect((await send(body + " ".repeat(224_000))).status).toBe(400);
    expect(denied).toHaveBeenCalledTimes(1);
  },
);
