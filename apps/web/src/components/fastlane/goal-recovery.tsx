"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import {
  idempotencyKey,
  usePlanningFetch,
} from "@/modules/planning/client/api";
import { Button, Modal } from "./ui";

type Goal = { text: string; version: number | null };
type Command = {
  body: string;
  key: string;
  at: number;
  acknowledged: boolean;
  receiptVersion?: number;
};
type Props = {
  open: boolean;
  initial: Goal;
  ready: boolean;
  path: string;
  onClose: () => void;
  onCurrent: (goal: Goal) => void;
  notify: (message: string) => void;
};
const retryWindow = 23 * 60 * 60 * 1000;
function checked(value: unknown): Goal {
  if (value === null) return { text: "", version: null };
  if (typeof value !== "object" || !value) throw new Error("Invalid goal");
  const row = value as Record<string, unknown>;
  if (
    typeof row.text !== "string" ||
    !Number.isSafeInteger(row.version) ||
    Number(row.version) < 1
  )
    throw new Error("Invalid goal");
  return { text: row.text, version: Number(row.version) };
}

/** Private text stays in this mounted editor only. Authority departure retires it. */
export function GoalRecovery(props: Props) {
  const workspace = useWorkspace();
  const auth = useAuth();
  const scope = JSON.stringify([
    workspace.actor?.id,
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
  return (
    <GoalEditor
      key={scope}
      {...props}
      authorized={
        workspace.status === "ready" &&
        Boolean(
          workspace.actor &&
            workspace.selectedWorkspace &&
            auth.isLoaded &&
            auth.isSignedIn,
        )
      }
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

function GoalEditor({
  open,
  initial,
  ready,
  onClose,
  onCurrent,
  notify,
  authorized,
  isCurrent,
}: Props & { authorized: boolean; isCurrent: () => boolean }) {
  const planningFetch = usePlanningFetch();
  const [draft, setDraft] = useState(initial.text);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [base, setBase] = useState(initial);
  const knownVersion = useRef(initial.version ?? 0);
  const [review, setReview] = useState<Goal | null>(null);
  const [needsReview, setNeedsReview] = useState(false);
  const [command, setCommand] = useState<Command | null>(null);
  const commandRef = useRef(command);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const mounted = useRef(false);
  const sequence = useRef(0);
  const wasOpen = useRef(false);
  const valid = () => mounted.current && isCurrent() && authorized;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current += 1;
    };
  }, []);
  useEffect(() => {
    if (open && !wasOpen.current && !commandRef.current && !needsReview) {
      setDraft(initial.text);
      setBase(initial);
      knownVersion.current = Math.max(
        knownVersion.current,
        initial.version ?? 0,
      );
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
    const ordinal = ++sequence.current;
    try {
      const current = checked(
        await planningFetch<unknown>("/api/planning/objective"),
      );
      if (!valid() || ordinal !== sequence.current) return;
      const submitted = acknowledged
        ? (JSON.parse(acknowledged.body) as {
            text: string;
            expectedVersion: number | null;
          })
        : null;
      if (
        submitted &&
        (current.version === null ||
          current.version <
            (acknowledged?.receiptVersion ?? Number.MAX_SAFE_INTEGER))
      )
        throw new Error("Older goal read");
      if (
        acknowledged &&
        current.version === acknowledged.receiptVersion &&
        current.text !== submitted?.text
      )
        throw new Error("Contradictory goal read");
      if ((current.version ?? 0) < knownVersion.current)
        throw new Error("Older goal read");
      knownVersion.current = current.version ?? 0;
      onCurrent(current);
      setError("");
      if (acknowledged) {
        retain(null);
        setBase(current);
        if (submitted && current.text === submitted.text) {
          setNeedsReview(false);
          setReview(null);
          setNotice("Goal save confirmed. Current goal checked.");
          if (draftRef.current.trim() === submitted.text) {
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
    const operation = retry
      ? commandRef.current
      : {
          body: JSON.stringify({
            text: draft.trim(),
            expectedVersion: base.version,
          }),
          key: idempotencyKey(),
          at: Date.now(),
          acknowledged: false,
        };
    if (!operation) return;
    if (operation.acknowledged) {
      await readCurrent(operation);
      return;
    }
    if (Date.now() < operation.at || Date.now() - operation.at >= retryWindow) {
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
      const saved = checked(
        await planningFetch<unknown>("/api/planning/objective", {
          method: "PATCH",
          headers: { "Idempotency-Key": operation.key },
          body: operation.body,
        }),
      );
      if (!valid() || ordinal !== sequence.current) return;
      const submitted = JSON.parse(operation.body) as {
        text: string;
        expectedVersion: number | null;
      };
      if (
        saved.text !== submitted.text ||
        saved.version === null ||
        saved.version <= (submitted.expectedVersion ?? 0)
      )
        throw new Error("Unusable goal receipt");
      knownVersion.current = Math.max(knownVersion.current, saved.version);
      acknowledged = {
        ...operation,
        acknowledged: true,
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
        status === 409 &&
        cause instanceof Error &&
        cause.message === "The goal changed. Reload and try again."
      ) {
        retain(null);
        setNeedsReview(true);
        setReview(null);
        setError(
          "The goal changed. Reload the current goal and review your text.",
        );
      } else if (status === 400 || status === 422 || status === 413) {
        retain(null);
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
  if (!open) return null;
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
        {needsReview && (
          <Button
            disabled={busy || !authorized}
            onClick={() => void readCurrent()}
          >
            Reload current goal
          </Button>
        )}
        {needsReview && review && !command && (
          <>
            <Button
              disabled={busy}
              onClick={() => {
                setBase(review);
                setNeedsReview(false);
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
              Your original save is retained in this page. Closing the editor
              keeps its exact retry. Leaving this page loses this recovery.
            </p>
            <Button
              disabled={busy || !authorized}
              onClick={() => void save(true)}
            >
              {command.acknowledged
                ? "Check saved goal"
                : "Retry exact goal save"}
            </Button>
            {!command.acknowledged && (
              <Button
                disabled={busy || !authorized}
                onClick={() => void readCurrent()}
              >
                Read current goal
              </Button>
            )}
          </>
        )}
        <Button
          type="submit"
          className="dark"
          disabled={
            !ready ||
            !authorized ||
            busy ||
            Boolean(command) ||
            needsReview ||
            !draft.trim()
          }
        >
          Save goal
        </Button>
      </form>
    </Modal>
  );
}
