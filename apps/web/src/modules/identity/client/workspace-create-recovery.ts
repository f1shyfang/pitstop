import { z } from "zod";

const creationResult = z.object({
  workspace: z.object({ id: z.uuid(), name: z.string() }),
});

export function readWorkspaceCreateResult(value: unknown) {
  const result = creationResult.safeParse(value);
  if (!result.success)
    throw Error(
      "The workspace creation response could not be verified. Retry the exact request.",
    );
  return result.data;
}

const markerSchema = z.strictObject({
  protocol: z.literal("identity.workspace-create.v1"),
  operationId: z.uuid(),
  nameHash: z.string().regex(/^[a-f0-9]{64}$/),
  acknowledgedWorkspaceId: z.uuid().optional(),
});
export type WorkspaceCreateMarker = z.infer<typeof markerSchema>;
export type WorkspaceCreateFrame = {
  raw: string | null;
  marker: WorkspaceCreateMarker | null;
  error: string;
  unavailable: boolean;
};
export async function workspaceNameHash(name: string) {
  if (!crypto.subtle)
    throw Error(
      "Secure recovery fingerprinting is unavailable. Keep this page open.",
    );
  const bytes = new TextEncoder().encode(name.trim().normalize("NFC"));
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
/** Keys use public actor/session IDs; no name, bearer token or raw credential is retained. */
export class WorkspaceCreateRecovery {
  readonly key: string;
  frame: WorkspaceCreateFrame = {
    raw: null,
    marker: null,
    error: "",
    unavailable: false,
  };
  constructor(actorId: string, sessionId: string) {
    this.key = `identity.workspace-create.v1:${JSON.stringify([actorId, sessionId])}`;
  }
  read() {
    let raw: string | null;
    try {
      raw = sessionStorage.getItem(this.key);
    } catch {
      this.frame = {
        raw: null,
        marker: null,
        error: "Workspace creation recovery storage is unavailable.",
        unavailable: true,
      };
      return this.frame;
    }
    if (raw === this.frame.raw && !this.frame.unavailable) return this.frame;
    let marker: WorkspaceCreateMarker | null = null;
    if (raw !== null) {
      try {
        marker = markerSchema.parse(JSON.parse(raw));
      } catch {
        /* Invalid data requires explicit review. */
      }
    }
    this.frame = {
      raw,
      marker,
      error:
        raw !== null && !marker
          ? "Workspace creation recovery data is invalid."
          : "",
      unavailable: false,
    };
    return this.frame;
  }
  save(marker: WorkspaceCreateMarker, expected: WorkspaceCreateFrame) {
    if (sessionStorage.getItem(this.key) !== expected.raw) {
      this.read();
      throw Error(
        "Recovery data changed. Review the current workspace creation before continuing.",
      );
    }
    const raw = JSON.stringify(markerSchema.parse(marker));
    sessionStorage.setItem(this.key, raw);
    if (sessionStorage.getItem(this.key) !== raw) {
      this.read();
      throw Error(
        "Recovery data changed. Review the current workspace creation before continuing.",
      );
    }
    this.frame = { raw, marker, error: "", unavailable: false };
    return this.frame;
  }
  clear(expected: WorkspaceCreateFrame) {
    if (sessionStorage.getItem(this.key) !== expected.raw) {
      this.read();
      throw Error(
        "Recovery data changed. Review the current workspace creation before continuing.",
      );
    }
    sessionStorage.removeItem(this.key);
    if (sessionStorage.getItem(this.key) !== null) {
      this.read();
      throw Error(
        "Recovery data changed. Review the current workspace creation before continuing.",
      );
    }
    this.frame = { raw: null, marker: null, error: "", unavailable: false };
  }
}
export async function workspaceCreateWithTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  controller: AbortController,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () =>
      reject(
        new Error(
          "Workspace creation is not confirmed. Retry the same request or review a separate intent.",
        ),
      );
    controller.signal.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => controller.abort(), 30_000);
  });
  try {
    return await Promise.race([run(controller.signal), interrupted]);
  } finally {
    clearTimeout(timer);
    if (abort) controller.signal.removeEventListener("abort", abort);
  }
}
