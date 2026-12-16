import { expect, vi } from "vitest";

// These retention and suppression fixtures need an admitted manual source.
// Keep all other runtime checks and restore the real configuration before
// maintenance, provider work or any subsequent request.
export async function withManualAuthoring<T>(run: () => Promise<T>) {
  const composition = await import("./runtime");
  const actual = composition.getIntelligenceRuntime;
  const controlled = vi
    .spyOn(composition, "getIntelligenceRuntime")
    .mockImplementationOnce(() => {
      const runtime = actual();
      if (!runtime)
        throw new Error("Manual retention fixture needs the real runtime");
      return { ...runtime, config: { ...runtime.config, privacyReady: true } };
    });
  try {
    const result = await run();
    expect(controlled).toHaveBeenCalledTimes(1);
    return result;
  } finally {
    controlled.mockRestore();
  }
}
