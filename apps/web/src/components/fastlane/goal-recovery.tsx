"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { useWorkspaceApi } from "@/lib/client/api-fetch";
import type { BrandProfile } from "@/modules/brand/domain/model";
import {
  idempotencyKey,
  usePlanningFetch,
} from "@/modules/planning/client/api";
import {
  type GoalCommand as Command,
  type Goal,
  useGoalDraft,
} from "./goal-draft-scope";
import { Button, Modal } from "./ui";

type Props = {
  open: boolean;
  initial: Goal;
  ready: boolean;
  path: string;
  onClose: () => void;
  onCurrent: (goal: Goal) => void;
  notify: (message: string) => void;
};
// The server expires a replay key after 24 hours. Stop earlier to allow for transport delays.
const retryWindow = 23 * 60 * 60 * 1000;
function retryOpen(command: Command) {
  const age = Date.now() - command.at;
  return age >= 0 && age < retryWindow;
}
export function checkedGoal(value: unknown, workspaceId: string | null): Goal {
  if (value === null) return { text: "", version: null };
  if (typeof value !== "object" || !value) throw new Error("Invalid goal");
  const row = value as Record<string, unknown>;
  if (
    ("workspace_id" in row && row.workspace_id !== workspaceId) ||
    typeof row.text !== "string" ||
    !row.text.trim() ||
    [...row.text].length > 2000 ||
    !Number.isSafeInteger(row.version) ||
    Number(row.version) < 1
  )
    throw new Error("Invalid goal");
  return { text: row.text, version: Number(row.version) };
}

/** Only the mounted Strategy page can restore an edit for this membership. */
export function GoalRecovery(props: Props) {
  const workspace = useWorkspace();
  const auth = useAuth();
  const scope = JSON.stringify([
    workspace.actor?.id,
    auth.userId,
    auth.sessionId,
    workspace.selectedWorkspace?.id,
    workspace.selectedWorkspace?.role,
    workspace.selectedWorkspace?.joinedAt,
    workspace.generation,
    workspace.status,
    auth.isLoaded,
    auth.isSignedIn,
    props.path,
  ]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  if (
    workspace.status !== "ready" ||
    !workspace.actor ||
    !workspace.selectedWorkspace ||
    !auth.isLoaded ||
    !auth.isSignedIn ||
    !auth.sessionId
  )
    return null;
  return (
    <GoalEditor
      key={scope}
      {...props}
      workspaceId={workspace.selectedWorkspace.id}
      isCurrent={() => {
        const current = workspace.current();
        return (
          currentScope.current === scope &&
          current.generation === workspace.generation &&
          current.status === workspace.status &&
          current.actor?.id === workspace.actor?.id &&
          current.selectedWorkspace?.id === workspace.selectedWorkspace?.id &&
          current.selectedWorkspace?.role ===
            workspace.selectedWorkspace?.role &&
          current.selectedWorkspace?.joinedAt ===
            workspace.selectedWorkspace?.joinedAt
        );
      }}
    />
  );
}

function GoalPresets({
  workspaceId,
  draft,
  onSelect,
}: {
  workspaceId: string;
  draft: string;
  onSelect: (value: string) => void;
}) {
  const { request } = useWorkspaceApi();
  const [brand, setBrand] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const profile = await request<BrandProfile>(
          "/api/brand/:workspaceId/profile",
          {
            signal: controller.signal,
          },
        );
        const name = profile.fields.name?.value;
        if (
          !controller.signal.aborted &&
          profile.workspaceId === workspaceId &&
          typeof name === "string"
        )
          setBrand(name.trim());
      } catch {
        // Presets are optional. Free text works without Brand data.
      }
    }
    void load();
    return () => controller.abort();
  }, [request, workspaceId]);
  if (!brand) return null;
  return (
    <div className="goal-options">
      {[
        `Get more leads for ${brand}`,
        `Get more sales for ${brand}`,
        `Grow awareness of ${brand}`,
      ].map((text) => (
        <button
          key={text}
          type="button"
          className={draft === text ? "selected" : ""}
          aria-pressed={draft === text}
          onClick={() => onSelect(text)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function GoalEditor({
  open,
  initial,
  ready,
  onClose,
  onCurrent,
  notify,
  workspaceId,
  isCurrent,
}: Props & { workspaceId: string; isCurrent: () => boolean }) {
  const planningFetch = usePlanningFetch();
  const memory = useGoalDraft();
  const saved =
    memory && memory.record.current?.membership === memory.membership
      ? memory.record.current
      : null;
  const [draft, setDraft] = useState(saved?.draft ?? initial.text);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [base, setBase] = useState(saved?.base ?? initial);
  const knownVersion = useRef(
    Math.max(initial.version ?? 0, saved?.knownVersion ?? 0),
  );
  const [review, setReview] = useState<Goal | null>(null);
  const [reviewedExpired, setReviewedExpired] = useState(false);
  const [needsReview, setNeedsReview] = useState(
    Boolean(saved && !saved.command),
  );
  const [command, setCommand] = useState<Command | null>(
    saved?.command ?? null,
  );
  const commandRef = useRef(command);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(
    saved
      ? saved.command
        ? "Your earlier save needs checking. Your text is still here."
        : "Your text was restored. Review the current goal before saving."
      : "",
  );
  const mounted = useRef(false);
  const sequence = useRef(0);
  const wasOpen = useRef(false);
  const valid = () => mounted.current && isCurrent();
  useLayoutEffect(() => {
    if (!isCurrent()) return;
    // A fresh page read can finish after the editor restores an older command.
    if (ready)
      knownVersion.current = Math.max(
        knownVersion.current,
        initial.version ?? 0,
      );
    if (!memory) return;
    const keep = command || needsReview || (open && draft !== base.text);
    memory.record.current = keep
      ? {
          membership: memory.membership,
          draft,
          command,
          base,
          knownVersion: knownVersion.current,
        }
      : null;
  }, [
    memory,
    isCurrent,
    ready,
    initial.version,
    command,
    needsReview,
    open,
    draft,
    base,
  ]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current += 1;
    };
  }, []);
  useLayoutEffect(() => {
    if (open && !wasOpen.current && !commandRef.current && !needsReview) {
      setDraft(initial.text);
      setBase(initial);
      setError("");
      setNotice("");
    }
    wasOpen.current = open;
  }, [open, initial, needsReview]);
  function retain(value: Command | null) {
    commandRef.current = value;
    setCommand(value);
  }

  async function readCurrent(acknowledged?: Command) {
    if (!valid() || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setReview(null);
    const pending = commandRef.current;
    const expiredAtRead =
      pending &&
      !pending.receiptVersion &&
      Date.now() - pending.at >= retryWindow;
    setReviewedExpired(false);
    const ordinal = ++sequence.current;
    try {
      const current = checkedGoal(
        await planningFetch<unknown>("/api/planning/objective"),
        workspaceId,
      );
      if (!valid() || ordinal !== sequence.current) return;
      // The PATCH may replay an old receipt. Only a fresh, consistent GET
      // can update the page or dismiss a user's later draft.
      if ((current.version ?? 0) < knownVersion.current)
        throw new Error("Older goal read");
      if (
        (acknowledged &&
          current.version === acknowledged.receiptVersion &&
          current.text !== acknowledged.body.text) ||
        (ready &&
          current.version === initial.version &&
          current.text !== initial.text)
      )
        throw new Error("Contradictory goal read");
      knownVersion.current = current.version ?? 0;
      onCurrent(current);
      setError("");
      if (acknowledged) {
        retain(null);
        setBase(current);
        if (current.text === acknowledged.body.text) {
          const laterEdit = draftRef.current.trim() !== acknowledged.body.text;
          // A closed editor must not reset a newer draft on its next open.
          const reviewLater = laterEdit && !wasOpen.current;
          setNeedsReview(reviewLater);
          setReview(null);
          setNotice(
            reviewLater
              ? "Your earlier goal was saved. Review the current goal before saving your later edits."
              : "Goal save confirmed. Current goal checked.",
          );
          if (!laterEdit) {
            notify("Goal saved.");
            onClose();
          }
        } else {
          setNeedsReview(true);
          setReview(current);
          setNotice(
            "Goal save confirmed. The current goal has changed again. Review it before saving.",
          );
        }
      } else {
        setReview(current);
        setReviewedExpired(Boolean(expiredAtRead));
        setNeedsReview(true);
      }
    } catch {
      if (valid() && ordinal === sequence.current)
        setError("Current goal could not load. Your text is retained.");
    } finally {
      if (valid() && ordinal === sequence.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  async function save(retry = false) {
    if (
      !valid() ||
      busyRef.current ||
      !ready ||
      (!retry && (commandRef.current || needsReview || !draft.trim()))
    )
      return;
    const operation: Command | null = retry
      ? commandRef.current
      : {
          body: { text: draft.trim(), expectedVersion: base.version },
          key: idempotencyKey(),
          at: Date.now(),
        };
    if (!operation) return;
    if (operation.receiptVersion) {
      await readCurrent(operation);
      return;
    }
    if (!retryOpen(operation)) {
      setError(
        "The retry window has ended. Check the current goal before planning a separate change.",
      );
      return;
    }
    retain(operation);
    busyRef.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    const ordinal = ++sequence.current;
    let acknowledged: Command | undefined;
    try {
      const saved = checkedGoal(
        await planningFetch<unknown>("/api/planning/objective", {
          method: "PATCH",
          headers: { "Idempotency-Key": operation.key },
          body: JSON.stringify(operation.body),
        }),
        workspaceId,
      );
      if (!valid() || ordinal !== sequence.current) return;
      const submitted = operation.body;
      if (
        saved.text !== submitted.text ||
        saved.version === null ||
        saved.version !== (submitted.expectedVersion ?? 0) + 1
      )
        throw new Error("Unusable goal receipt");
      knownVersion.current = Math.max(knownVersion.current, saved.version);
      acknowledged = {
        ...operation,
        receiptVersion: saved.version,
      };
      retain(acknowledged);
    } catch (cause) {
      if (!valid() || ordinal !== sequence.current) return;
      const status =
        typeof cause === "object" && cause !== null && "status" in cause
          ? cause.status
          : null;
      if (
        // The route maps both a version mismatch and a pending replay to CONFLICT.
        status === 409 &&
        cause instanceof Error &&
        cause.message === "The goal changed. Reload and try again."
      ) {
        // The server has ruled out the submitted revision, including a
        // missing goal when a concurrent first save won the insert.
        knownVersion.current = Math.max(
          knownVersion.current,
          (operation.body.expectedVersion ?? 0) + 1,
        );
        retain(null);
        setNeedsReview(true);
        setReview(null);
        setError(
          "The goal changed. Reload the current goal and review your text.",
        );
      } else if (status === 400 || status === 422 || status === 413) {
        retain(null);
        if (!wasOpen.current) setNeedsReview(true);
        setError(
          "Goal save was refused. Review your text before saving again.",
        );
      } else
        setError(
          "Goal save is unconfirmed. Retry the exact save to check its outcome.",
        );
    } finally {
      if (valid() && ordinal === sequence.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
    if (acknowledged && valid()) await readCurrent(acknowledged);
  }
  if (!open)
    return ready && (command || needsReview) ? (
      <p role="status">
        {command
          ? "An earlier goal save needs checking."
          : "You have an unsaved goal."}{" "}
        Select Change to review it.
      </p>
    ) : null;
  return (
    <Modal title="Your goal" drawer onClose={onClose}>
      <p>What should Guido work towards for your business?</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label>
          Goal
          <textarea
            rows={3}
            value={draft}
            maxLength={2000}
            required
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        <GoalPresets
          workspaceId={workspaceId}
          draft={draft}
          onSelect={setDraft}
        />
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {busy && <p role="status">Checking goal save…</p>}
        {review && (
          <section aria-label="Current workspace goal">
            <p>Current goal</p>
            <p>{review.text || "No workspace goal"}</p>
            <p>Version {review.version ?? "new"}</p>
          </section>
        )}
        {needsReview && !command && (
          <Button disabled={busy} onClick={() => void readCurrent()}>
            Reload current goal
          </Button>
        )}
        {review && command && !command.receiptVersion && reviewedExpired && (
          <>
            <p>
              The retry window has ended. Setting this save aside does not
              confirm or cancel it. Review the current goal before making a
              separate change.
            </p>
            <Button
              disabled={busy}
              onClick={() => {
                if (
                  !valid() ||
                  busyRef.current ||
                  commandRef.current !== command ||
                  Date.now() - command.at < retryWindow
                )
                  return;
                retain(null);
                setReviewedExpired(false);
                setNotice("The earlier save remains unconfirmed.");
                setError("");
              }}
            >
              Set aside expired save
            </Button>
          </>
        )}
        {needsReview && review && !command && (
          <>
            <Button
              disabled={busy}
              onClick={() => {
                setBase(review);
                setNeedsReview(false);
                setNotice("");
                setReview(null);
                setError("");
              }}
            >
              Keep my goal
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                setDraft(review.text);
                setBase(review);
                setNeedsReview(false);
                setNotice("");
                setReview(null);
                setError("");
              }}
            >
              Use current goal
            </Button>
          </>
        )}
        {command && (
          <>
            <p>
              You can close this editor and return to check the save. Leaving
              Strategy clears your draft and retry details.
            </p>
            <Button disabled={busy} onClick={() => void save(true)}>
              {command.receiptVersion
                ? "Check saved goal"
                : "Retry exact goal save"}
            </Button>
            {!command.receiptVersion && (
              <Button disabled={busy} onClick={() => void readCurrent()}>
                Read current goal
              </Button>
            )}
          </>
        )}
        <Button
          type="submit"
          className="dark"
          disabled={
            !ready || busy || Boolean(command) || needsReview || !draft.trim()
          }
        >
          Save goal
        </Button>
      </form>
    </Modal>
  );
}
