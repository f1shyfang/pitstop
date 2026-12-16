"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CreativeMediaRecord,
  CreativeWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import { Button, Modal } from "./ui";

export type StudioMediaSet = {
  id: string;
  name: string;
  mediaType: "image" | "video";
  version: number;
  members: { mediaId: string; mediaVersion: number; position: number }[];
};

function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : "The media set is unavailable.";
}

/** Edits exact saved member versions; listing newer media never upgrades them. */
export function MediaSetEditor({
  api,
  setId,
  media,
  onClose,
  onSaved,
  mediaCursor,
  mediaLoading,
  mediaError,
  loadMoreMedia,
}: {
  api: CreativeWorkspaceApi;
  setId: string;
  media: CreativeMediaRecord[];
  onClose: () => void;
  onSaved: () => void;
  mediaCursor: string | null;
  mediaLoading: boolean;
  mediaError: string;
  loadMoreMedia: () => void;
}) {
  const [saved, setSaved] = useState<StudioMediaSet | null>(null);
  const [name, setName] = useState("");
  const [members, setMembers] = useState<StudioMediaSet["members"]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reloadRequired, setReloadRequired] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const alive = useRef(true);
  const operation = useRef(0);
  const pending = useRef(false);
  const current = useCallback(
    () => alive.current && api.isCurrent?.() !== false,
    [api],
  );
  const path = `/api/workspaces/:workspaceId/creative/sets/${encodeURIComponent(setId)}`;
  const load = useCallback(async () => {
    const sequence = ++operation.current;
    setLoading(true);
    setError("");
    try {
      const result = await api.request<{ set: StudioMediaSet }>(path);
      if (!current() || sequence !== operation.current) return;
      if (result.set.id !== setId)
        throw Error("The returned set does not match this selection.");
      setSaved(result.set);
      setName(result.set.name);
      setMembers(
        [...result.set.members].sort((a, b) => a.position - b.position),
      );
      setReloadRequired(false);
      setConfirmArchive(false);
    } catch (cause) {
      if (current() && sequence === operation.current) setError(message(cause));
    } finally {
      if (current() && sequence === operation.current) setLoading(false);
    }
  }, [api, path, setId, current]);
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      operation.current++;
    };
  }, [load]);
  async function mutate(archive: boolean) {
    if (
      !saved ||
      !current() ||
      loading ||
      pending.current ||
      reloadRequired ||
      (!archive && !name.trim())
    )
      return;
    if (
      !archive &&
      (members.length > 100 ||
        new Set(members.map((member) => member.mediaId)).size !==
          members.length ||
        !members.every(
          (member) =>
            saved.members.some(
              (original) =>
                original.mediaId === member.mediaId &&
                original.mediaVersion === member.mediaVersion,
            ) ||
            media.some(
              (item) =>
                item.id === member.mediaId &&
                item.version === member.mediaVersion &&
                item.status === "ready" &&
                item.mediaType === saved.mediaType,
            ),
        ))
    ) {
      setError(
        "Selected media is no longer available. Remove it or explicitly choose a current ready version before saving.",
      );
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await api.request(path, {
        method: archive ? "DELETE" : "PATCH",
        body: JSON.stringify(
          archive
            ? { expectedVersion: saved.version }
            : {
                expectedVersion: saved.version,
                name: name.trim(),
                members: members.map((item, position) => ({
                  ...item,
                  position,
                })),
              },
        ),
      });
      if (!current()) return;
      onSaved();
      onClose();
    } catch (cause) {
      if (!current()) return;
      setError(message(cause));
      // A failed/uncertain write may have committed. Reload its authoritative
      // version before another mutation; never replay a changed intent blindly.
      setReloadRequired(true);
      setConfirmArchive(false);
    } finally {
      pending.current = false;
      if (current()) setBusy(false);
    }
  }
  const disabled = busy || loading || reloadRequired;
  return (
    <Modal
      title="Edit media set"
      onClose={() => {
        if (!pending.current) onClose();
      }}
    >
      {loading && <p role="status">Loading saved set…</p>}
      {busy && <p role="status">Saving media set…</p>}
      {error && <p role="alert">{error}</p>}
      {(!saved || reloadRequired || error) && !loading && (
        <>
          {reloadRequired && (
            <p>
              Reload the saved set before making another change. Reload discards
              your local edits.
            </p>
          )}
          <Button disabled={busy} onClick={() => void load()}>
            Reload current set
          </Button>
        </>
      )}
      {saved && (
        <>
          <p>
            {saved.mediaType} set · version {saved.version}
          </p>
          <label>
            Set name
            <input
              aria-label="Set name"
              value={name}
              maxLength={200}
              disabled={disabled}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <ol aria-label="Ordered set members">
            {members.map((item, index) => (
              <li key={item.mediaId}>
                <span>
                  Media {item.mediaId} · version {item.mediaVersion}
                </span>
                <Button
                  disabled={disabled || index === 0}
                  onClick={() =>
                    setMembers((previous) => {
                      const next = [...previous];
                      [next[index - 1], next[index]] = [
                        next[index],
                        next[index - 1],
                      ];
                      return next;
                    })
                  }
                >
                  Move {item.mediaId} up
                </Button>
                <Button
                  disabled={disabled || index === members.length - 1}
                  onClick={() =>
                    setMembers((previous) => {
                      const next = [...previous];
                      [next[index], next[index + 1]] = [
                        next[index + 1],
                        next[index],
                      ];
                      return next;
                    })
                  }
                >
                  Move {item.mediaId} down
                </Button>
                <Button
                  disabled={disabled}
                  onClick={() =>
                    setMembers((previous) =>
                      previous.filter(
                        (member) => member.mediaId !== item.mediaId,
                      ),
                    )
                  }
                >
                  Remove {item.mediaId}
                </Button>
              </li>
            ))}
          </ol>
          <p>
            Add verified {saved.mediaType} media. Existing members keep their
            saved versions.
          </p>
          {media
            .filter(
              (item) =>
                item.status === "ready" &&
                item.mediaType === saved.mediaType &&
                !members.some((member) => member.mediaId === item.id),
            )
            .map((item) => (
              <Button
                key={item.id}
                disabled={disabled || members.length >= 100}
                onClick={() =>
                  setMembers((previous) =>
                    previous.length >= 100 ||
                    previous.some((member) => member.mediaId === item.id)
                      ? previous
                      : [
                          ...previous,
                          {
                            mediaId: item.id,
                            mediaVersion: item.version,
                            position: previous.length,
                          },
                        ],
                  )
                }
              >
                Add {item.id} version {item.version}
              </Button>
            ))}
          <p>{members.length} of 100 media selected.</p>
          {mediaLoading && <p role="status">Loading available media…</p>}
          {mediaError && (
            <div role="alert">
              {mediaError}
              <Button
                disabled={disabled || mediaLoading}
                onClick={loadMoreMedia}
              >
                Retry available media
              </Button>
            </div>
          )}
          {mediaCursor && !mediaError && (
            <Button disabled={disabled || mediaLoading} onClick={loadMoreMedia}>
              Load more available media
            </Button>
          )}
          <Button
            disabled={disabled || !name.trim()}
            onClick={() => void mutate(false)}
          >
            Save set changes
          </Button>
          {!confirmArchive ? (
            <Button disabled={disabled} onClick={() => setConfirmArchive(true)}>
              Archive set
            </Button>
          ) : (
            <>
              <p>
                Archive this set? It will no longer be offered for new
                selections. Media files remain in your library.
              </p>
              <Button disabled={disabled} onClick={() => void mutate(true)}>
                Confirm archive set
              </Button>
              <Button disabled={busy} onClick={() => setConfirmArchive(false)}>
                Keep set
              </Button>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
