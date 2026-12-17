"use client";
import { useAuth } from "@clerk/nextjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/fastlane/ui";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError, useWorkspaceApi } from "@/lib/client/api-fetch";

type Detail = { name: string; version: number; role?: "owner" | "member" };
type Draft = {
  name: string;
  version: number;
  phase: "editing" | "conflict" | "uncertain" | "review";
  read: boolean;
};
function normalize(value: string) {
  return value.trim().normalize("NFC");
}
function validName(value: string) {
  return (
    value.length > 0 &&
    value.length <= 100 &&
    [...value].length <= 80 &&
    ![...value].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  );
}
function readDetail(value: unknown, id: string): Detail {
  if (!value || typeof value !== "object")
    throw Error("Invalid workspace detail");
  const result = value as {
    workspace?: { id?: unknown; name?: unknown; role?: unknown };
    version?: unknown;
  };
  if (
    typeof result.workspace?.name !== "string" ||
    (result.workspace.id !== undefined && result.workspace.id !== id) ||
    (result.workspace.role !== undefined &&
      result.workspace.role !== "owner" &&
      result.workspace.role !== "member") ||
    !Number.isSafeInteger(result.version) ||
    Number(result.version) < 1
  )
    throw Error("Invalid workspace detail");
  return {
    name: result.workspace.name,
    version: Number(result.version),
    role: result.workspace.role as "owner" | "member" | undefined,
  };
}
export function WorkspaceRename({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const identity = useWorkspace(),
    auth = useAuth();
  const scope = JSON.stringify([
    identity.status,
    identity.actor?.id,
    auth.sessionId,
    auth.isLoaded,
    auth.isSignedIn,
    identity.generation,
    identity.selectedWorkspace?.id,
    identity.selectedWorkspace?.role,
    identity.selectedWorkspace?.joinedAt,
  ]);
  const binding = useRef({ alive: true, epoch: 0, auth: "", authority: "" });
  const authKey = JSON.stringify([
    auth.sessionId,
    auth.isLoaded,
    auth.isSignedIn,
  ]);
  const authority =
    identity.status === "ready"
      ? JSON.stringify([
          identity.actor?.id,
          identity.selectedWorkspace?.id,
          identity.selectedWorkspace?.role,
          identity.selectedWorkspace?.joinedAt,
        ])
      : binding.current.authority;
  if (
    binding.current.auth !== authKey ||
    binding.current.authority !== authority
  ) {
    binding.current.auth = authKey;
    binding.current.authority = authority;
    binding.current.epoch++;
  }
  const epoch = binding.current.epoch;
  useEffect(() => {
    binding.current.alive = true;
    return () => {
      binding.current.alive = false;
    };
  }, []);
  return (
    <ScopedWorkspaceRename
      key={scope}
      notify={(message) => {
        if (binding.current.alive && binding.current.epoch === epoch)
          notify(message);
      }}
    />
  );
}
function ScopedWorkspaceRename({
  notify,
}: {
  notify: (message: string) => void;
}) {
  const identity = useWorkspace(),
    auth = useAuth(),
    { request } = useWorkspaceApi();
  const actorId = identity.actor?.id,
    id = identity.selectedWorkspace?.id,
    generation = identity.generation,
    role = identity.selectedWorkspace?.role,
    session = auth.sessionId;
  const currentRef = useRef({ identity, auth });
  currentRef.current = { identity, auth };
  const alive = useRef(true),
    sequence = useRef(0),
    readBusy = useRef(false),
    writeBusy = useRef(false),
    floor = useRef(0),
    readController = useRef<AbortController | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null),
    [draft, setDraft] = useState<Draft | null>(null),
    [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const [reviewRequired, setReviewRequired] = useState(false),
    [recoveryRead, setRecoveryRead] = useState(false),
    [unknownVersion, setUnknownVersion] = useState<number | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const ready =
    identity.status === "ready" &&
    Boolean(actorId && id && auth.isLoaded && auth.isSignedIn && session);
  const current = useCallback(() => {
    const live = currentRef.current,
      state = live.identity.current();
    return (
      alive.current &&
      state.status === "ready" &&
      state.actor?.id === actorId &&
      state.selectedWorkspace?.id === id &&
      state.selectedWorkspace?.role === role &&
      state.generation === generation &&
      live.auth.isLoaded &&
      live.auth.isSignedIn &&
      live.auth.sessionId === session
    );
  }, [actorId, id, role, generation, session]);
  const load = useCallback(async () => {
    if (!id || !current() || readBusy.current || writeBusy.current) return;
    const ticket = ++sequence.current;
    readBusy.current = true;
    const controller = new AbortController();
    readController.current = controller;
    setLoading(true);
    setRecoveryRead(false);
    setDraft((previous) =>
      previous ? { ...previous, phase: "review", read: false } : null,
    );
    setError("");
    try {
      const result = readDetail(
        await request<unknown>("/api/identity/workspaces/:workspaceId", {
          signal: controller.signal,
        }),
        id,
      );
      if (!current() || ticket !== sequence.current) return;
      if (result.version < floor.current) throw Error("Stale workspace detail");
      floor.current = result.version;
      setDetail(result);
      setRecoveryRead(true);
      setUnknownVersion((previous) =>
        previous !== null && result.version > previous ? null : previous,
      );
      setDraft((previous) =>
        previous && result.role !== "member"
          ? { ...previous, phase: "review", read: true }
          : null,
      );
    } catch (cause) {
      if (
        current() &&
        ticket === sequence.current &&
        !(cause instanceof Error && cause.name === "AbortError")
      )
        setError(
          cause instanceof ApiError
            ? cause.message
            : "Workspace details could not be loaded. Retry the current workspace read.",
        );
    } finally {
      if (current() && ticket === sequence.current) {
        readBusy.current = false;
        setLoading(false);
      }
    }
  }, [id, current, request]);
  useEffect(() => {
    alive.current = true;
    readBusy.current = false;
    void load();
    return () => {
      alive.current = false;
      sequence.current++;
      readController.current?.abort();
    };
  }, [load]);
  const cancel = () => {
    if (!current() || writeBusy.current) return;
    setDraft(null);
    setError("");
  };
  const keepCurrent = async () => {
    if (
      !current() ||
      writeBusy.current ||
      loading ||
      !draftRef.current?.read ||
      !detail ||
      normalize(draftRef.current.name) !== detail.name
    )
      return;
    cancel();
    try {
      await identity.refresh();
    } catch {
      if (current())
        setError(
          "The current name was kept. The workspace list could not refresh.",
        );
    }
  };
  const save = async () => {
    const selected = draftRef.current;
    if (
      !current() ||
      role !== "owner" ||
      !selected ||
      selected.phase !== "editing" ||
      !detail ||
      detail.role === "member" ||
      loading ||
      readBusy.current ||
      writeBusy.current ||
      !id
    )
      return;
    const name = normalize(selected.name);
    if (name === detail.name && selected.version === detail.version) return;
    if (!validName(name)) {
      setError("Workspace name must contain 1–80 visible characters.");
      return;
    }
    const version = selected.version;
    writeBusy.current = true;
    setSaving(true);
    setError("");
    try {
      const result = readDetail(
        await request<unknown>("/api/identity/workspaces/:workspaceId", {
          method: "PATCH",
          body: JSON.stringify({ name, version }),
        }),
        id,
      );
      if (!current()) return;
      if (
        result.version !== version + 1 ||
        result.name !== name ||
        result.role === "member"
      )
        throw Error("Unverified rename acknowledgement");
      floor.current = result.version;
      setDetail(result);
      setReviewRequired(false);
      setUnknownVersion(null);
      setDraft(null);
      try {
        await identity.refresh();
        const after = identity.current();
        // A matching own refresh may unmount this editor. Its current Identity
        // closure still masks a changed actor/session. No scope is inferred.
        if (
          after.status === "ready" &&
          after.actor?.id === actorId &&
          after.selectedWorkspace?.id === id &&
          after.selectedWorkspace.role === "owner" &&
          (after.generation === generation ||
            after.generation === generation + 2)
        ) {
          try {
            notify("Workspace name saved.");
          } catch {
            /* A notification cannot undo the acknowledged rename. */
          }
        }
      } catch {
        if (current())
          setError(
            "Workspace name saved. The workspace list could not refresh. Reload it to see the latest name.",
          );
      }
    } catch (cause) {
      if (!current()) return;
      const status = cause instanceof ApiError ? cause.status : 0;
      if (status !== 400 && status !== 422) {
        setReviewRequired(true);
        setRecoveryRead(false);
        if (status !== 409) setUnknownVersion(version);
      }
      setDraft((previous) =>
        previous
          ? {
              ...previous,
              phase:
                status === 400 || status === 422
                  ? "editing"
                  : status === 409
                    ? "conflict"
                    : "uncertain",
              read: false,
            }
          : previous,
      );
      setError(
        cause instanceof ApiError
          ? cause.message
          : "The name save is unconfirmed. Reload the current workspace name before saving again.",
      );
    } finally {
      writeBusy.current = false;
      if (current()) setSaving(false);
    }
  };
  if (!identity.selectedWorkspace || !ready) return null;
  const owner = role === "owner" && detail?.role !== "member",
    review = draft && draft.phase !== "editing";
  return (
    <section className="surface section-space" aria-label="Workspace details">
      <h2 className="label">Workspace details</h2>
      <div className="info-row">
        <div>
          <strong>{detail?.name ?? identity.selectedWorkspace.name}</strong>
          <p>
            {owner
              ? "Only the owner can rename this workspace."
              : "Only the workspace owner can rename it."}
          </p>
        </div>
        {owner && (
          <Button
            disabled={
              !detail ||
              loading ||
              saving ||
              Boolean(draft) ||
              (reviewRequired && !recoveryRead)
            }
            onClick={() => {
              if (detail && current()) {
                setDraft({
                  name: detail.name,
                  version: detail.version,
                  phase: reviewRequired ? "review" : "editing",
                  read: reviewRequired && recoveryRead,
                });
                setError("");
              }
            }}
          >
            Rename
          </Button>
        )}
      </div>
      {loading && <p role="status">Loading workspace details…</p>}
      {error && <p role="alert">{error}</p>}
      {unknownVersion !== null && (
        <p role="status">
          The earlier save is unconfirmed and may still finish. Cancel discards
          local edits. It does not undo that request.
        </p>
      )}
      {reviewRequired && !draft && (
        <p>
          Reload the current workspace name before reviewing another rename.
        </p>
      )}
      {!draft && (
        <Button disabled={loading || saving} onClick={() => void load()}>
          {detail ? "Reload workspace details" : "Retry workspace details"}
        </Button>
      )}
      {owner && draft && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label>
            Workspace name
            <input
              value={draft.name}
              maxLength={100}
              disabled={saving}
              required
              onChange={(event) => {
                if (!current() || writeBusy.current) return;
                const name = event.target.value;
                setDraft((previous) =>
                  previous ? { ...previous, name } : null,
                );
              }}
            />
          </label>
          {!validName(normalize(draft.name)) && !error && (
            <p role="alert">
              Workspace name must contain 1–80 visible characters.
            </p>
          )}
          {review && (
            <div>
              <p>
                {draft.phase === "uncertain"
                  ? "The earlier save may have completed. A read cannot identify which request changed the name."
                  : draft.phase === "conflict"
                    ? "The workspace changed. Reload its current name before reviewing your draft."
                    : "Your draft is unchanged. Review the current saved name before using its version."}
              </p>
              {draft.read && detail && (
                <p>
                  Current saved name: {detail.name}. Version {detail.version}.
                </p>
              )}
              <Button disabled={loading || saving} onClick={() => void load()}>
                Reload current workspace name
              </Button>
              {draft.read &&
                detail &&
                normalize(draft.name) === detail.name && (
                  <Button
                    disabled={loading || saving}
                    onClick={() => void keepCurrent()}
                  >
                    Keep current workspace name
                  </Button>
                )}
              {draft.read && detail && (
                <Button
                  disabled={loading || saving}
                  onClick={() => {
                    if (current()) {
                      setReviewRequired(false);
                      setDraft((previous) =>
                        previous
                          ? {
                              ...previous,
                              version: detail.version,
                              phase: "editing",
                              read: false,
                            }
                          : null,
                      );
                    }
                  }}
                >
                  Use current version for this draft
                </Button>
              )}
            </div>
          )}
          <Button
            type="submit"
            className="dark"
            disabled={
              loading ||
              saving ||
              Boolean(review) ||
              !validName(normalize(draft.name)) ||
              (normalize(draft.name) === detail?.name &&
                draft.version === detail.version)
            }
          >
            Save name
          </Button>
          <Button disabled={saving} onClick={cancel}>
            Cancel
          </Button>
        </form>
      )}
    </section>
  );
}
