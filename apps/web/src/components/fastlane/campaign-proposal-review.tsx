"use client";
import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError } from "@/lib/client/api-fetch";
import {
  idempotencyKey,
  usePlanningFetch,
} from "@/modules/planning/client/api";
import {
  type ProposalCommand,
  type ProposalDraft,
  proposalAnglePageSchema,
  proposalAudiencePageSchema,
  proposalDecisionSchema,
  proposalDetailSchema,
  proposalDraftSchema,
} from "@/modules/planning/client/campaign-proposal";
import { proposalReviewMemory } from "./campaign-proposal-memory";
import { Button } from "./ui";
import { useWorkspaceChatRecovery } from "./workspace-chat-recovery";

type Choice = {
  id: string;
  version: number;
  active: boolean;
  label?: string;
  name?: string;
};
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
export function CampaignProposalReview({
  proposalId,
  threadId,
  requestId,
  messageId,
}: {
  proposalId: string;
  threadId: string;
  requestId: string;
  messageId: string;
}) {
  const identity = useWorkspace(),
    host = useWorkspaceChatRecovery();
  const epoch = host?.epoch;
  const key = JSON.stringify([threadId, requestId, messageId, proposalId]);
  const memory = useMemo(
    () => proposalReviewMemory(host, key, epoch),
    [host, key, epoch],
  );
  useSyncExternalStore(memory.subscribe, memory.snapshot, memory.snapshot);
  const state = memory.state;
  const fetch = usePlanningFetch("resource-denied"),
    fetchRef = useRef(fetch);
  fetchRef.current = fetch;
  const live = useRef(identity);
  live.current = identity;
  const mounted = useRef(false),
    reads = useRef(0);
  const current = () => Boolean(host && host.epoch === epoch);
  const authorized = () =>
    current() &&
    live.current.current().status === "ready" &&
    (!host || host.allowed(epoch ?? -1));
  const ready = () => memory.retained && authorized();
  const [loading, setLoading] = useState(false),
    [denied, setDenied] = useState(false),
    [confirmed, setConfirmed] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [choicesOpen, setChoicesOpen] = useState(false);
  const [audiences, setAudiences] = useState<Choice[]>([]),
    [angles, setAngles] = useState<Choice[]>([]);
  const [choiceError, setChoiceError] = useState(""),
    [choiceBusy, setChoiceBusy] = useState(false),
    [cursor, setCursor] = useState<string | null>(null);
  const choiceTicket = useRef(0),
    loadedAudience = useRef<string | null>(null),
    failedCursor = useRef<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    memory.attach();
    return () => {
      mounted.current = false;
      reads.current++;
      choiceTicket.current++;
      memory.detach();
    };
  }, [memory]);
  const dirty = Boolean(
    state.detail && state.draft && !same(state.detail.draft, state.draft),
  );
  const locked = memory.busy || Boolean(state.pending) || loading || denied;
  const read = async () => {
    if (!ready() || memory.busy) return;
    const ticket = ++reads.current;
    setLoading(true);
    setConfirmed(false);
    memory.update({ error: "" });
    try {
      const result = proposalDetailSchema.parse(
        await fetchRef.current(`/api/planning/proposals/${proposalId}`),
      );
      if (!mounted.current || !current() || ticket !== reads.current) return;
      if (
        result.id !== proposalId ||
        result.threadId !== threadId ||
        result.requestId !== requestId ||
        result.messageId !== messageId
      )
        throw Error("Invalid association");
      const old = memory.state;
      if (
        result.version <
        Math.max(old.detail?.version ?? 0, old.result?.version ?? 0)
      )
        throw Error("Stale proposal read");
      let reviewed = old.draft;
      if (!reviewed && old.pending?.action === "accept") {
        const recovered = proposalDraftSchema.safeParse(
          JSON.parse(old.pending.body).reviewedDraft,
        );
        if (!recovered.success) throw Error("Unavailable reviewed command");
        reviewed = recovered.data;
      }
      setConfirmed(true);
      setDenied(false);
      const terminal =
        result.state === "accepted" || result.state === "rejected";
      memory.update({
        detail: result,
        draft: reviewed ?? structuredClone(result.draft),
        baseVersion: old.baseVersion || result.version,
        needsReview:
          old.needsReview ||
          Boolean(
            old.baseVersion &&
              (old.baseVersion !== result.version ||
                (old.detail && !same(old.detail.draft, result.draft))),
          ),
        ...(terminal
          ? {
              pending: null,
              uncertain: false,
              resultFromRead: old.resultFromRead || !old.result,
              result: {
                proposalId,
                state: result.state as "accepted" | "rejected",
                version: result.version,
                campaignId: result.acceptedCampaignId,
              },
            }
          : {}),
        error: "",
      });
    } catch (cause) {
      if (!mounted.current || !current() || ticket !== reads.current) return;
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
        setDenied(true);
        memory.update({
          detail: null,
          draft: null,
          result: null,
          error:
            "This proposal is unavailable. Recheck current access before inspecting it again.",
        });
      } else
        memory.update({
          error:
            "The current proposal could not be read. Your reviewed edits and any exact retry are retained.",
        });
    } finally {
      if (mounted.current && current() && ticket === reads.current)
        setLoading(false);
    }
  };
  const readOnMount = useRef(read);
  readOnMount.current = read;
  useEffect(() => {
    if (memory.state.open) void readOnMount.current();
  }, [memory]); // A remount revalidates, never submits.
  const open = () => {
    if (!authorized()) return;
    memory.update({ open: true });
    void read();
  };
  const updateDraft = (draft: ProposalDraft) => {
    if (ready() && !locked && !memory.busy && !memory.state.pending)
      memory.update({ draft, error: "" });
  };
  const decide = async (action: "accept" | "reject") => {
    if (
      !ready() ||
      memory.busy ||
      loading ||
      denied ||
      !state.detail ||
      state.result
    )
      return;
    let command = state.pending;
    if (command && command.action !== action) return;
    if (!command) {
      if (!confirmed) return;
      if (
        state.needsReview ||
        state.detail.state !== "proposed" ||
        state.baseVersion !== state.detail.version
      )
        return;
      if (
        action === "accept" &&
        !proposalDraftSchema.safeParse(state.draft).success
      ) {
        memory.update({
          error:
            "Review a valid objective (up to 2,000 characters), audience and at most 50 distinct angles. Only ordinary text is supported.",
        });
        return;
      }
      const body = JSON.stringify({
        expectedVersion: state.baseVersion,
        ...(action === "accept" ? { reviewedDraft: state.draft } : {}),
      });
      if (new TextEncoder().encode(body).byteLength > 16384) {
        memory.update({
          error:
            "This reviewed draft exceeds the 16 KiB request limit. Shorten the text before saving.",
        });
        return;
      }
      command = {
        action,
        key: idempotencyKey(),
        body,
        version: state.baseVersion,
      };
      memory.update({ pending: command, uncertain: false, error: "" });
    }
    const original: ProposalCommand = command;
    memory.busy = true;
    memory.update({ error: "" });
    ++reads.current;
    setLoading(false);
    try {
      const result = proposalDecisionSchema.parse(
        await fetchRef.current(
          `/api/planning/proposals/${proposalId}/${action}`,
          {
            method: "POST",
            headers: { "Idempotency-Key": original.key },
            body: original.body,
          },
        ),
      );
      if (!current() || memory.state.pending !== original) return;
      if (
        result.proposalId !== proposalId ||
        result.state !== (action === "accept" ? "accepted" : "rejected") ||
        result.version <= original.version
      )
        throw Error("Invalid receipt");
      memory.update({
        pending: null,
        result,
        uncertain: false,
        resultFromRead: false,
        error: "",
      });
    } catch (cause) {
      if (!current() || memory.state.pending !== original) return;
      const freshMissing =
        cause instanceof ApiError &&
        cause.status === 404 &&
        !memory.state.uncertain;
      if (cause instanceof ApiError && (cause.status === 409 || freshMissing))
        setConfirmed(false);
      if (
        cause instanceof ApiError &&
        ([400, 409, 413, 422].includes(cause.status) || freshMissing)
      ) {
        memory.update({
          pending: null,
          uncertain: false,
          needsReview: cause.status === 409 || freshMissing,
          error: freshMissing
            ? "The proposal or a selected reference is unavailable. Reload the current proposal and explicitly review your edits before trying a corrected decision."
            : cause.status === 409
              ? "This proposal changed or the command conflicted. Reload its current version and explicitly review it before a new decision."
              : "The decision was refused. Review the draft before trying again.",
        });
      } else
        memory.update({
          uncertain: true,
          error:
            "The decision outcome is unknown. It may already have saved a campaign. Read the current proposal or retry only the exact decision below.",
        });
    } finally {
      if (current()) {
        memory.busy = false;
        memory.update({});
      }
    }
  };
  const loadChoices = async (page: string | null = null) => {
    if (!ready() || locked) return;
    const ticket = ++choiceTicket.current,
      audienceId = memory.state.draft?.audienceId;
    const ownsChoices = () =>
      mounted.current &&
      current() &&
      ticket === choiceTicket.current &&
      audienceId === memory.state.draft?.audienceId;
    setChoiceBusy(true);
    setChoiceError("");
    if (page === null) {
      setAudiences([]);
      setAngles([]);
      setCursor(null);
      loadedAudience.current = null;
    }
    failedCursor.current = page;
    try {
      const audiencePage = proposalAudiencePageSchema.parse(
        await fetchRef.current("/api/planning/audiences"),
      );
      if (!ownsChoices() || !ready()) return;
      const anglePage = audienceId
        ? proposalAnglePageSchema.parse(
            await fetchRef.current(
              `/api/planning/angles?${new URLSearchParams({ audienceId, ...(page ? { cursor: page } : {}) })}`,
            ),
          )
        : { items: [], nextCursor: null };
      if (!ownsChoices() || !ready()) return;
      if (anglePage.items.some((item) => item.audienceId !== audienceId))
        throw Error("Invalid angle association");
      setAudiences(audiencePage.items.filter((a) => a.active));
      setAngles((old) =>
        page
          ? [
              ...old,
              ...anglePage.items.filter((a) => !old.some((v) => v.id === a.id)),
            ]
          : anglePage.items,
      );
      setCursor(anglePage.nextCursor ?? null);
      loadedAudience.current = audienceId ?? null;
    } catch (cause) {
      if (!ownsChoices()) return;
      if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) {
        setAudiences([]);
        setAngles([]);
        setCursor(null);
        loadedAudience.current = null;
      }
      if (ready())
        setChoiceError(
          "Current audience and angle choices could not be read. Retry without changing your selected IDs.",
        );
    } finally {
      if (mounted.current && current() && ticket === choiceTicket.current)
        setChoiceBusy(false);
    }
  };
  if (!authorized())
    return (
      <p>
        Proposal review is unavailable until current workspace access is
        verified.
      </p>
    );
  if (!memory.retained)
    return (
      <>
        <p>
          This page is holding 50 reviews. Hide a finished or unchanged review
          to make room. Pending decisions remain available for retry.
        </p>
        <Button onClick={open}>Try opening this review again</Button>
      </>
    );
  if (!state.open)
    return <Button onClick={open}>Review campaign proposal</Button>;
  return (
    <section aria-label="Campaign proposal review" className="surface-card">
      <h3>Campaign proposal</h3>
      <p>
        Private draft review. Saving creates an editable campaign draft, without
        approval or scheduling.
      </p>
      {state.error && <p role="alert">{state.error}</p>}
      <Button disabled={memory.busy || loading} onClick={() => void read()}>
        {loading ? "Reading current proposal…" : "Reload current proposal"}
      </Button>
      {state.result ? (
        <>
          {state.resultFromRead && (
            <p>
              This is the current saved proposal state. Reading it did not apply
              any retained reviewed edits.
            </p>
          )}
          <p>
            {state.result.state === "accepted"
              ? "Campaign draft saved. It is not approved or scheduled."
              : "Proposal rejected. No campaign draft was created by this decision."}
          </p>
          {state.result.campaignId && (
            <Link href={`/strategy/campaign/${state.result.campaignId}`}>
              Open saved campaign
            </Link>
          )}
        </>
      ) : state.detail && state.draft && !denied ? (
        <>
          <details>
            <summary>Original proposal (unchanged)</summary>
            <p>{state.detail.draft.objectiveText || "No objective supplied"}</p>
            <p>Audience: {state.detail.draft.audienceId ?? "None"}</p>
            <p>Angles: {state.detail.draft.angleIds?.join(", ") || "None"}</p>
          </details>
          {state.detail.state !== "proposed" ? (
            <p>
              This proposal is {state.detail.state}. It cannot create another
              campaign.
            </p>
          ) : (
            <>
              <p>
                Version {state.baseVersion} ·{" "}
                {dirty ? "Reviewed edits not yet saved" : "Not yet applied"}
              </p>
              <label>
                Reviewed objective
                <textarea
                  aria-label="Reviewed objective"
                  value={state.draft.objectiveText ?? ""}
                  disabled={locked}
                  onChange={(e) =>
                    updateDraft({
                      ...state.draft,
                      objectiveText: e.target.value,
                    })
                  }
                />
              </label>
              <p>Selected audience: {state.draft.audienceId ?? "None"}</p>
              <ol>
                {state.draft.angleIds?.map((id) => (
                  <li key={id}>
                    {id}{" "}
                    <Button
                      disabled={locked}
                      onClick={() =>
                        updateDraft({
                          ...state.draft,
                          angleIds: (state.draft?.angleIds ?? []).filter(
                            (value) => value !== id,
                          ),
                        })
                      }
                    >
                      Remove angle {id}
                    </Button>
                  </li>
                ))}
              </ol>
              {state.draft.audienceId && (
                <Button
                  disabled={locked}
                  onClick={() => {
                    const {
                      audienceId: _,
                      angleIds: __,
                      ...rest
                    } = state.draft ?? {};
                    choiceTicket.current++;
                    setChoiceBusy(false);
                    setChoiceError("");
                    failedCursor.current = null;
                    loadedAudience.current = null;
                    setAngles([]);
                    setCursor(null);
                    updateDraft(rest);
                  }}
                >
                  Remove audience and all selected angles
                </Button>
              )}
              <Button
                disabled={locked}
                onClick={() => {
                  setChoicesOpen(true);
                  void loadChoices();
                }}
              >
                Choose current audience and angles
              </Button>
              {choicesOpen && (
                <fieldset disabled={locked}>
                  <legend>Current workspace choices</legend>
                  <p>
                    Changing audience requires first removing the selected
                    audience and its angles. No choices are selected
                    automatically.
                  </p>
                  {choiceError && <p role="alert">{choiceError}</p>}
                  <Button
                    disabled={choiceBusy}
                    onClick={() => void loadChoices(failedCursor.current)}
                  >
                    Retry choices
                  </Button>
                  {audiences.map((a) => (
                    <Button
                      key={a.id}
                      disabled={
                        choiceBusy ||
                        Boolean(choiceError) ||
                        Boolean(state.draft?.audienceId)
                      }
                      onClick={() => {
                        updateDraft({ ...state.draft, audienceId: a.id });
                        choiceTicket.current++;
                        setAngles([]);
                        setCursor(null);
                        loadedAudience.current = null;
                      }}
                    >
                      {a.label ?? a.id}
                    </Button>
                  ))}
                  {state.draft.audienceId &&
                    loadedAudience.current !== state.draft.audienceId && (
                      <Button
                        disabled={choiceBusy}
                        onClick={() => void loadChoices()}
                      >
                        Load selected audience angles
                      </Button>
                    )}
                  {angles
                    .filter((a) => a.active)
                    .map((a) => (
                      <Button
                        key={a.id}
                        disabled={
                          choiceBusy ||
                          Boolean(choiceError) ||
                          loadedAudience.current !== state.draft?.audienceId ||
                          state.draft?.angleIds?.includes(a.id) ||
                          (state.draft?.angleIds?.length ?? 0) >= 50
                        }
                        onClick={() =>
                          updateDraft({
                            ...state.draft,
                            angleIds: [...(state.draft?.angleIds ?? []), a.id],
                          })
                        }
                      >
                        Add angle {a.name ?? a.id}
                      </Button>
                    ))}
                  {cursor && (
                    <Button
                      disabled={choiceBusy || Boolean(choiceError)}
                      onClick={() => void loadChoices(cursor)}
                    >
                      Load more angles
                    </Button>
                  )}
                </fieldset>
              )}
              {state.needsReview && (
                <>
                  <p>
                    Review the current original and your retained edits before
                    using version {state.detail.version}.
                  </p>
                  <Button
                    disabled={locked || !confirmed}
                    onClick={() => {
                      if (!confirmed || !ready()) return;
                      memory.update({
                        baseVersion: state.detail?.version ?? state.baseVersion,
                        needsReview: false,
                        error: "",
                      });
                    }}
                  >
                    Use current proposal version with my reviewed edits
                  </Button>
                </>
              )}
              {state.pending ? (
                <>
                  <p>
                    The original decision and reviewed fields are locked. No new
                    copy will be submitted automatically.
                  </p>
                  <Button
                    disabled={memory.busy || loading}
                    onClick={() => {
                      if (state.pending) void decide(state.pending.action);
                    }}
                  >
                    {memory.busy ? "Sending decision…" : "Retry exact decision"}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    disabled={locked || state.needsReview || !confirmed}
                    onClick={() => void decide("accept")}
                  >
                    Save campaign draft
                  </Button>
                  <Button
                    disabled={
                      locked ||
                      state.needsReview ||
                      !confirmed ||
                      (dirty && !discard)
                    }
                    onClick={() => void decide("reject")}
                  >
                    Reject proposal
                  </Button>
                  {dirty && (
                    <label>
                      <input
                        type="checkbox"
                        checked={discard}
                        onChange={(e) => setDiscard(e.target.checked)}
                      />
                      Reject without saving my reviewed edits
                    </label>
                  )}
                </>
              )}
            </>
          )}
        </>
      ) : null}
      <Button
        onClick={() => {
          reads.current++;
          choiceTicket.current++;
          setLoading(false);
          setChoiceBusy(false);
          setChoicesOpen(false);
          setAudiences([]);
          setAngles([]);
          setCursor(null);
          setChoiceError("");
          loadedAudience.current = null;
          failedCursor.current = null;
          memory.update({ open: false });
          setDiscard(false);
        }}
      >
        Hide review (retain edits and retry)
      </Button>
    </section>
  );
}
