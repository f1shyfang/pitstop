export async function readReplicateResponse(
  response: Response,
  maxBytes: number,
): Promise<Record<string, unknown> | undefined> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes)
    return undefined;
  try {
    let text: string;
    if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let totalBytes = 0;
      let output = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          return undefined;
        }
        output += decoder.decode(value, { stream: true });
      }
      text = output + decoder.decode();
    } else {
      text = await response.text();
      if (new TextEncoder().encode(text).byteLength > maxBytes)
        return undefined;
    }
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
