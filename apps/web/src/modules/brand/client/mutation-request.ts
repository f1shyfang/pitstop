export class BrandMutationKeys {
  private readonly keys = new Map<
    string,
    { key: string; command: Record<string, unknown> }
  >();

  begin(
    path: string,
    method: string,
    body: Record<string, unknown>,
    expectedRevision: number,
  ): { key: string; command: Record<string, unknown> } {
    const intent = JSON.stringify([path, method, body]);
    const prior = this.keys.get(intent);
    if (prior) return prior;
    const attempt = {
      key: crypto.randomUUID(),
      command: { expectedRevision, ...body },
    };
    this.keys.set(intent, attempt);
    return attempt;
  }

  complete(path: string, method: string, body: Record<string, unknown>): void {
    this.keys.delete(JSON.stringify([path, method, body]));
  }

  clear(): void {
    this.keys.clear();
  }
}

export type CompletionToken = { workspaceKey: string; instance: number };

export function isCompletionCurrent(
  token: CompletionToken,
  workspaceKey: string,
  instance: number,
): boolean {
  return token.workspaceKey === workspaceKey && token.instance === instance;
}

export function preferNewerRevision<T extends { revision: number }>(
  current: T | null,
  incoming: T,
): T {
  return current && current.revision > incoming.revision ? current : incoming;
}

export function mutationRequestOptions(
  method: string,
  body: Record<string, unknown>,
  idempotencyKey: string,
): RequestInit {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(body),
  };
}
