"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Icon } from "@/components/fastlane/ui";
import { useIndustryProfile } from "@/modules/brand/client/industry-profile-scope";
import {
  type CreativeWorkspaceApi,
  useWorkspace,
} from "../../client/workspace-client";
import { LocalDraftReview, ReviewedDraft } from "./industry-draft-review";
import {
  type BriefFields,
  failureText,
  type Mode,
  type Preview,
  type Run,
  type RunMarker,
  runStorage,
  type Selection,
  SocialApiError,
  type Sources,
  sameSelection,
  socialPostApi,
  type Ticket,
  type Variant,
} from "./social-post-api";

const row = {
  display: "flex",
  flexWrap: "wrap",
  gap: 10,
  alignItems: "center",
} as const;
const stack = { display: "grid", gap: 16, minWidth: 0 } as const;
const grid = {
  display: "grid",
  gap: 14,
  gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,240px),1fr))",
};
const modes = { brand_only: "Brand only", rag: "Brand + examples" };
const start = {
  prepare: "Start preparation",
  full: "Generate 3 posts",
  refine: "Refine post",
  validate: "Validate revision",
  recovery_prepare: "Prepare recovery",
};
const fields = {
  audience: "Audience",
  topic: "Topic",
  objective: "Objective",
  takeaway: "Takeaway",
};
const blank: BriefFields = {
  audience: "",
  topic: "",
  objective: "",
  takeaway: "",
};
type Post = Variant & {
  check: string;
  accepted: boolean;
  historical?: boolean;
};
type Draft = { base: string; body: string };
type Props = {
  workspaceId: string;
  scope: Pick<CreativeWorkspaceApi, "isCurrent" | "signal">;
};

export function SocialPostEditor(props: Props) {
  const [open, setOpen] = useState(false);
  const session = useIndustryProfile(props.workspaceId);
  const { actorId } = useWorkspace();
  return (
    <section
      aria-label="Social posts"
      className="form-panel"
      style={{
        ...stack,
        marginBottom: 24,
        background: "var(--surface)",
        boxShadow: "var(--card-shadow)",
        overflowWrap: "anywhere",
      }}
    >
      <div style={{ ...row, justifyContent: "space-between" }}>
        <div>
          <span className="label">
            <Icon name="send" size={15} /> Social posts
          </span>
          <h2 style={{ marginTop: 6 }}>Write from a brand brief</h2>
          <p style={{ marginTop: 4 }}>
            Review sources and compare three drafts before choosing a post.
          </p>
        </div>
        {!open && (
          <Button className="dark" onClick={() => setOpen(true)}>
            Create social post
          </Button>
        )}
      </div>
      {session?.selection ? (
        <LocalDraftReview
          key={session.key}
          profile={session.selection.profile}
        />
      ) : session && !open ? (
        <div>
          <Button href="/brand">Set up industry guidance in Brand</Button>
        </div>
      ) : null}
      {open && (
        <Editor
          key={JSON.stringify([props.workspaceId, actorId])}
          {...props}
          close={() => setOpen(false)}
        />
      )}
    </section>
  );
}

async function currentPosts(
  api: ReturnType<typeof socialPostApi>,
  posts: Variant[],
  contextId?: string,
) {
  const rows = await Promise.all(posts.map((p) => api.read(p.variantId)));
  const current = rows[0].selection;
  if (
    rows.some(
      (r, index) =>
        r.variantId !== posts[index].variantId ||
        !sameSelection(r.selection, current) ||
        r.setId !== current.setId ||
        r.setId !== posts[index].selection.setId,
    ) ||
    (current.variantId === null) !== (current.revisionId === null) ||
    (current.variantId !== null &&
      !rows.some(
        (r) =>
          r.variantId === current.variantId &&
          r.revisionId === current.revisionId,
      ))
  )
    throw new SocialApiError("SELECTION_CONFLICT");
  const context = contextId ?? rows[0].contextId;
  return {
    selection: current,
    contextId: context,
    posts: rows.map((r, index) => ({
      ...r,
      slot: posts[index].slot,
      check: r.validation?.state ?? "unchecked",
      historical: r.contextId !== context,
    })),
  };
}

function verifyRevision(
  saved: Pick<Variant, "variantId" | "revisionId" | "selection"> & {
    setId: string;
  },
  post: Pick<Variant, "variantId" | "revisionId">,
  selection: Selection,
) {
  const next =
    selection.revisionId === post.revisionId
      ? {
          ...selection,
          revisionId: saved.revisionId,
          version: selection.version + 1,
        }
      : selection;
  if (
    saved.setId !== selection.setId ||
    saved.variantId !== post.variantId ||
    saved.revisionId === post.revisionId ||
    !sameSelection(next, saved.selection)
  )
    throw new SocialApiError("SELECTION_CONFLICT");
}

function terminalRecovery(run: Run) {
  return (
    run.purpose === "recovery_prepare" &&
    ["cancelled", "failed", "expired"].includes(run.phase)
  );
}

function Editor({ workspaceId, scope, close }: Props & { close(): void }) {
  const api = useMemo(
    () => socialPostApi(workspaceId, scope),
    [scope, workspaceId],
  );
  const profile = useIndustryProfile(workspaceId)?.selection?.profile;
  const { actorId, id, status: workspaceStatus } = useWorkspace();
  const storage = useMemo(
    () =>
      actorId && id === workspaceId && workspaceStatus === "ready"
        ? runStorage(actorId, workspaceId)
        : null,
    [actorId, id, workspaceId, workspaceStatus],
  );
  const [lost, setLost] = useState<RunMarker>();
  const [restore, setRestore] = useState(false);
  const marker = useRef<RunMarker | undefined>(undefined);
  const adoption = useRef<
    { confirmId: string; adoptId: string; contextId?: string } | undefined
  >(undefined);
  const [memoryOnly, setMemoryOnly] = useState(false);
  const remember = useCallback(
    (value?: RunMarker) => {
      marker.current = value;
      try {
        if (!storage) throw new Error("No active user");
        if (value) storage.save(value);
        else storage.clear();
      } catch {
        setMemoryOnly(true);
      }
    },
    [storage],
  );
  const [sources, setSources] = useState<Sources>();
  const [choice, setChoice] = useState<Mode>();
  const [exclusions, setExclusions] = useState<string[]>([]);
  const [brief, setBrief] = useState(blank);
  const [ticket, setTicket] = useState<Ticket>();
  const [consent, setConsent] = useState(false);
  const [run, setRun] = useState<Run>();
  const [polling, setPolling] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [context, setContext] = useState<{
    id: string;
    use: "generation" | "revision_recovery";
  }>();
  const contextId = context?.id;
  const [selection, setSelection] = useState<Selection>();
  const [posts, setPosts] = useState<Post[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [instruction, setInstruction] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const executing = useRef(false);
  const deny = useCallback((cause: unknown) => {
    if (cause instanceof DOMException && cause.name === "AbortError") return;
    if (cause instanceof SocialApiError && cause.code === "QUOTE_EXPIRED")
      setTicket(undefined);
    setError(failureText(cause));
    setMessage("");
    if (
      cause instanceof SocialApiError &&
      ([401, 403, 404].includes(cause.status) ||
        cause.code === "SOURCE_QUARANTINED")
    ) {
      setSources(undefined);
      setConsent(false);
      setContext(undefined);
      setSelection(undefined);
      setLost(undefined);
      setInstruction("");
      setExclusions([]);
      setPosts([]);
      setPreview(undefined);
      setDrafts({});
      setTicket(undefined);
      setRun(undefined);
      setPolling(false);
    }
    if (
      cause instanceof SocialApiError &&
      [
        "REVISION_CONFLICT",
        "SELECTION_CONFLICT",
        "STALE_SELECTION",
        "VALIDATION_REQUIRED",
        "ACCEPTANCE_REQUIRED",
        "CONTEXT_STALE",
      ].includes(cause.code)
    ) {
      setPosts((old) =>
        old.map((p) => ({ ...p, accepted: false, check: "stale" })),
      );
      setTicket(undefined);
    }
  }, []);
  useEffect(() => {
    let current = true;
    function restoreMarker() {
      try {
        const saved = storage?.read();
        if (!saved) return false;
        marker.current = saved;
        setLost(saved);
        setRestore(true);
        setChoice(saved.mode);
        return true;
      } catch {
        setMemoryOnly(true);
        return false;
      }
    }
    api.sources().then(
      (result) => {
        if (!current) return;
        restoreMarker();
        setSources(result);
      },
      (cause) => {
        if (!current) return;
        // Admission may fail after the last credit is held. The marker
        // grants no access. Reauthorize the run and its heads via GET.
        if (
          cause instanceof SocialApiError &&
          [403, 503].includes(cause.status) &&
          restoreMarker()
        ) {
          setSources(undefined);
          return;
        }
        deny(cause);
      },
    );
    return () => {
      current = false;
    };
  }, [api, deny, storage]);

  async function perform(action: () => Promise<void>) {
    if (executing.current) return;
    executing.current = true;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await action();
    } catch (cause) {
      deny(cause);
    } finally {
      executing.current = false;
      setBusy(false);
    }
  }
  const clearReview = useCallback(() => {
    setSelection(undefined);
    setPosts([]);
    setPreview(undefined);
    setDrafts({});
    setContext(undefined);
    setInstruction("");
    setTicket(undefined);
    setConsent(false);
  }, []);
  const update = useCallback(
    (status: Run) => {
      setLost(undefined);
      setRun(status);
      if (status.superseded) {
        clearReview();
        setPolling(false);
        remember();
        return;
      }
      if (status.phase !== "completed") {
        if (
          status.purpose === "validate" &&
          ["cancelled", "failed", "expired"].includes(status.phase)
        )
          setPosts((old) =>
            old.map((post) =>
              post.check === "running"
                ? { ...post, check: "unavailable", accepted: false }
                : post,
            ),
          );
        return;
      }
      if (status.variants?.length) {
        const variants = status.variants;
        setSelection(variants[0].selection);
        setPosts(() => {
          const incoming = variants.map((p) => ({
            ...p,
            check: status.checks[p.revisionId] ?? "unavailable",
            accepted: false,
          }));
          return incoming.sort((a, b) => a.slot - b.slot);
        });
        setInstruction("");
      } else if (status.purpose === "validate") {
        setPosts((previous) =>
          previous.map((v) =>
            status.checks[v.revisionId]
              ? { ...v, check: status.checks[v.revisionId], accepted: false }
              : v,
          ),
        );
      }
    },
    [clearReview, remember],
  );
  // A refinement returns one slot. Resolve all three from the original
  // run under one current-head guard instead of merging stale siblings.
  const readRun = useCallback(
    async (locator: RunMarker, minimum = 0) => {
      const status = await api.status(locator.operationId);
      if (status.purpose !== locator.purpose || status.version < minimum)
        throw new SocialApiError("CONTEXT_STALE");
      if (
        status.superseded ||
        status.phase !== "completed" ||
        status.purpose !== "refine"
      )
        return status;
      if (!locator.fullId) throw new SocialApiError("CONTEXT_STALE");
      const base = await api.status(locator.fullId);
      if (base.superseded) return base;
      const changed = status.variants?.[0];
      if (
        base.purpose !== "full" ||
        base.phase !== "completed" ||
        base.setId !== status.setId ||
        !changed ||
        !base.variants?.some(
          (p) => p.variantId === changed.variantId && p.slot === changed.slot,
        )
      )
        throw new SocialApiError("CONTEXT_STALE");
      return base;
    },
    [api],
  );
  // Reconnect via authorized reads only, even if the original quote expired.
  useEffect(() => {
    if (!restore || !lost) return;
    let current = true;
    async function reconnect(saved: RunMarker) {
      try {
        const result = await readRun(saved);
        if (!current) return;
        if (result.superseded) {
          update(result);
          return;
        }
        const restoreOriginal = terminalRecovery(result);
        if (result.purpose === "recovery_prepare" && !restoreOriginal) {
          clearReview();
          update(result);
          setPolling(
            ["queued", "generating", "validating"].includes(result.phase),
          );
          return;
        }
        const baseOptional = result.purpose === "validate" || restoreOriginal;
        let base: Run | null = result.purpose === "full" ? result : null;
        if (!base && saved.fullId) {
          try {
            base = await api.status(saved.fullId);
          } catch (cause) {
            if (
              !baseOptional ||
              (cause instanceof DOMException && cause.name === "AbortError")
            )
              throw cause;
          }
        }
        if (!current) return;
        if (base?.superseded && !baseOptional) {
          update(base);
          return;
        }
        let heads: Awaited<ReturnType<typeof currentPosts>> | undefined;
        if (base?.variants) {
          const variants = base.variants;
          try {
            if (
              restoreOriginal &&
              (base.purpose !== "full" || base.setId !== saved.target?.setId)
            )
              throw new SocialApiError("CONTEXT_STALE");
            const refreshed = await currentPosts(api, variants);
            if (
              refreshed.posts.some(
                (post, index) =>
                  post.historical ||
                  post.revisionId !== variants[index].revisionId,
              )
            )
              throw new SocialApiError("CONTEXT_STALE");
            heads = refreshed;
          } catch (cause) {
            if (
              !restoreOriginal ||
              (cause instanceof DOMException && cause.name === "AbortError")
            )
              throw cause;
          }
        }
        if (!current) return;
        if (heads) {
          update(result);
          setContext({ id: heads.contextId, use: "generation" });
          setPosts(heads.posts);
          setSelection(heads.selection);
        } else {
          if (baseOptional) clearReview();
          update(result);
        }
        setPolling(
          ["queued", "generating", "validating"].includes(result.phase),
        );
      } catch (cause) {
        if (!current) return;
        if (
          cause instanceof SocialApiError &&
          cause.status === 404 &&
          cause.code === "NOT_FOUND"
        ) {
          // A deleted run has no status to restore. Never submit a replacement.
          remember();
        }
        deny(cause);
      } finally {
        if (current) setRestore(false);
      }
    }
    void reconnect(lost);
    return () => {
      current = false;
    };
  }, [api, clearReview, deny, lost, readRun, remember, restore, update]);
  // Poll only the existing operation. Text being edited lives separately
  // from server snapshots so an arriving status cannot discard keystrokes.
  useEffect(() => {
    if (!polling || !run || busy) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const saved = marker.current;
        if (!saved || saved.operationId !== run.operationId)
          throw new SocialApiError("CONTEXT_STALE");
        const result = await readRun(saved, run.version);
        if (!current) return;
        update(result);
        if (!["queued", "generating", "validating"].includes(result.phase))
          setPolling(false);
      } catch (cause) {
        if (current) {
          setPolling(false);
          deny(cause);
        }
      }
    }, 900);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [busy, deny, polling, run, update, readRun]);

  const active =
    !!run &&
    ["queued", "generating", "validating", "reconciliation_pending"].includes(
      run.phase,
    );
  // A replayed enqueue or cancellation can already be completed. Only
  // the status endpoint returns the drafts. Keep retrying that same read
  // available if the first status request failed.
  const needsResult =
    run?.phase === "completed" &&
    (run.purpose === "full" || run.purpose === "refine") &&
    !run.superseded &&
    !run.variants?.length;
  const locked = busy || !!lost || active || needsResult || polling || !!ticket;
  const selected = posts.find(
    (post) =>
      post.variantId === selection?.variantId &&
      post.revisionId === selection?.revisionId,
  );
  const dirty = posts.some((post) => drafts[post.variantId]);
  const pendingReview =
    run?.phase === "completed" &&
    (run.purpose === "prepare" || run.purpose === "recovery_prepare") &&
    !preview;
  function price(request: () => Promise<Ticket>) {
    void perform(async () => {
      setConsent(false);
      setTicket(await request());
    });
  }
  function changeDraft(post: Post, body: string) {
    setMessage("");
    setDrafts((current) => {
      const next = { ...current };
      if (body === post.body) delete next[post.variantId];
      else
        next[post.variantId] = {
          base: current[post.variantId]?.base ?? post.revisionId,
          body,
        };
      return next;
    });
  }
  async function refresh() {
    const heads = await currentPosts(api, posts, contextId);
    if (
      selection &&
      (heads.selection.version < selection.version ||
        (heads.selection.version === selection.version &&
          !sameSelection(selection, heads.selection)))
    )
      throw new SocialApiError("SELECTION_CONFLICT");
    setSelection(heads.selection);
    setPosts(heads.posts);
  }
  async function submit() {
    if (!ticket || !consent || !choice) return;
    const { operationId, purpose } = ticket;
    const fullId = purpose === "prepare" ? undefined : marker.current?.fullId;
    const saved: RunMarker = {
      operationId,
      purpose,
      mode: choice,
      fullId: purpose === "full" ? operationId : fullId,
      target: selection,
      targetSlot: purpose === "recovery_prepare" ? selected?.slot : undefined,
    };
    setConsent(false);
    setTicket(undefined);
    const previous = marker.current;
    if (purpose === "recovery_prepare") adoption.current = undefined;
    remember(saved);
    let state: Run;
    try {
      state = await api.submit(ticket, true);
    } catch (cause) {
      if (
        cause instanceof SocialApiError &&
        cause.status < 500 &&
        cause.code !== "CONTEXT_STALE"
      ) {
        remember(previous);
        throw cause;
      }
      // The server may already have accepted the hold. Do not issue a
      // replacement quote or repeat consent while the outcome is unknown.
      setRun(undefined);
      setLost(saved);
      setRestore(true);
      return;
    }
    setRun(state);
    setPolling(true);
    if (state.purpose === "prepare" || state.purpose === "recovery_prepare")
      setPreview(undefined);
    if (
      state.purpose === "validate" &&
      !["cancelled", "failed", "expired"].includes(state.phase)
    )
      setPosts((old) =>
        old.map((p) =>
          p.revisionId === ticket.resource
            ? { ...p, check: "running", accepted: false }
            : p,
        ),
      );
  }
  async function review() {
    if (!run || !choice || !sources) return;
    if (run.purpose === "recovery_prepare" && dirty)
      throw new SocialApiError("SELECTION_CONFLICT");
    const next = await api.preview(run.operationId, choice, exclusions);
    if (
      next.brief.platform !== sources.platform ||
      next.brief.subject.brandId !== sources.subject.brandId ||
      next.brief.subject.productId !== sources.subject.productId ||
      next.brief.subject.speakerId !== sources.subject.speakerId
    )
      throw new SocialApiError("CONTEXT_STALE");
    if (run.purpose === "recovery_prepare") clearReview();
    setPreview(next);
  }
  const requiresPreparation = preview?.examples.some((e) =>
    exclusions.includes(e.sourceId),
  );
  async function confirm() {
    if (!preview || requiresPreparation) return;
    if (run?.purpose === "recovery_prepare") {
      const saved = marker.current;
      const target = saved?.target;
      const slot = saved?.targetSlot;
      if (
        dirty ||
        saved?.operationId !== run.operationId ||
        !target?.variantId ||
        !target.revisionId ||
        !slot ||
        (selection && !sameSelection(target, selection))
      )
        throw new SocialApiError("SELECTION_CONFLICT");
      const revision = {
        variantId: target.variantId,
        revisionId: target.revisionId,
      };
      adoption.current ??= {
        confirmId: crypto.randomUUID(),
        adoptId: crypto.randomUUID(),
      };
      const attempt = adoption.current;
      // The recovery commands lock and verify the original head, while the
      // ordinary revision reader correctly rejects its obsolete source facts.
      attempt.contextId ??= (
        await api.confirm(preview, attempt.confirmId)
      ).contextId;
      const next = await api.adopt(
        revision,
        attempt.contextId,
        target.version,
        attempt.adoptId,
      );
      verifyRevision(next, revision, target);
      const adopted = await api.read(next.variantId);
      if (
        adopted.variantId !== next.variantId ||
        adopted.revisionId !== next.revisionId ||
        adopted.setId !== next.setId ||
        adopted.contextId !== attempt.contextId ||
        !sameSelection(adopted.selection, next.selection)
      )
        throw new SocialApiError("SELECTION_CONFLICT");
      adoption.current = undefined;
      setSelection(next.selection);
      setContext({ id: adopted.contextId, use: "revision_recovery" });
      setPosts([{ ...adopted, slot, check: "unchecked" }]);
      remember();
      setMessage(
        "Context adopted. Validate the saved revision before acceptance.",
      );
      setPreview(undefined);
    } else {
      setContext({
        id: (await api.confirm(preview)).contextId,
        use: "generation",
      });
    }
    setRun(undefined);
  }
  const status = run?.phase.replaceAll("_", " ");
  const actionsDisabled =
    locked ||
    dirty ||
    pendingReview ||
    (run?.purpose === "recovery_prepare" && !!preview);
  const canUse = !!selected && !actionsDisabled && selected.check === "valid";
  return (
    <>
      {!sources && !run && !error && (
        <div role="status">
          {restore
            ? "Checking the existing request…"
            : "Checking workspace access…"}
        </div>
      )}
      {!sources && run && (
        <div style={stack}>
          <p role="status">
            {run.superseded ? "This run was superseded." : `Run ${status}.`} New
            generation is unavailable.
          </p>
          {posts.map((post) => (
            <label key={post.variantId}>
              Post {post.slot}
              <textarea readOnly rows={6} value={post.body} />
            </label>
          ))}
          {active && !polling && (
            <Button
              onClick={() => {
                setError("");
                setPolling(true);
              }}
            >
              Refresh status
            </Button>
          )}
        </div>
      )}
      {sources && (
        <>
          <div
            style={{
              ...row,
              borderTop: "1px solid var(--line)",
              paddingTop: 16,
            }}
          >
            <strong>{sources.platform === "x" ? "X" : "LinkedIn"}</strong>
            <small className="muted">Brand {sources.subject.brandId}</small>
            {sources.subject.productId && (
              <small>Product {sources.subject.productId}</small>
            )}
            {sources.subject.speakerId && (
              <small>Speaker {sources.subject.speakerId}</small>
            )}
            {choice && <span className="label">{modes[choice]}</span>}
          </div>
          {lost && (
            <div role="status">
              {restore
                ? "Checking the existing request…"
                : "Submission uncertain. Check the existing request before continuing."}
              {!restore && (
                <Button
                  onClick={() => {
                    setError("");
                    setRestore(true);
                  }}
                >
                  Refresh status
                </Button>
              )}
            </div>
          )}
          {memoryOnly && (
            <p role="status">
              Reload recovery is unavailable. Keep this tab open until the
              request finishes.
            </p>
          )}
          {!lost && !contextId && !pendingReview && !preview && !active && (
            <div className="form-panel">
              <h3>1. Define the brief</h3>
              <fieldset
                disabled={locked}
                style={{
                  border: 0,
                  padding: 0,
                  margin: "15px 0 0",
                  minWidth: 0,
                }}
              >
                <legend className="label">Source mode</legend>
                <div style={row}>
                  {sources.modes.map((value) => (
                    <label
                      key={value}
                      style={{ ...row, margin: "8px 16px 0 0" }}
                    >
                      <input
                        type="radio"
                        name="source-mode"
                        style={{
                          width: 17,
                          height: 17,
                          accentColor: "var(--accent)",
                          margin: 0,
                        }}
                        checked={choice === value}
                        onChange={() => setChoice(value)}
                      />
                      {modes[value]}
                    </label>
                  ))}
                </div>
                {profile && (
                  <div style={{ marginTop: 12 }}>
                    <p>Voice · {profile.voice}</p>
                    {!brief.audience && (
                      <Button
                        disabled={locked}
                        onClick={() =>
                          setBrief((current) =>
                            current.audience
                              ? current
                              : { ...current, audience: profile.audience },
                          )
                        }
                      >
                        Use suggested audience · {profile.audience}
                      </Button>
                    )}
                  </div>
                )}
                <div style={grid}>
                  {(Object.keys(fields) as (keyof BriefFields)[]).map(
                    (field) => (
                      <label key={field}>
                        {fields[field]}
                        <input
                          type="text"
                          value={brief[field]}
                          maxLength={2000}
                          onChange={(event) =>
                            setBrief({ ...brief, [field]: event.target.value })
                          }
                        />
                      </label>
                    ),
                  )}
                </div>
              </fieldset>
              <p style={{ margin: "8px 0 14px" }}>
                A quote saves your brief. Processing starts only after you
                approve the price.
              </p>
              {choice === "rag" && exclusions.length > 0 && (
                <div style={row}>
                  <span>Excluded examples: {exclusions.length}</span>
                  <Button disabled={locked} onClick={() => setExclusions([])}>
                    Clear exclusions
                  </Button>
                </div>
              )}
              {!ticket && (
                <Button
                  className="dark"
                  disabled={
                    locked ||
                    !choice ||
                    Object.values(brief).some((s) => !s.trim())
                  }
                  onClick={() =>
                    choice &&
                    price(() => api.prepare(sources, choice, brief, exclusions))
                  }
                >
                  Get preparation quote
                </Button>
              )}
            </div>
          )}
          {run && (
            <div
              className="inline-notice"
              style={{ ...row, justifyContent: "space-between" }}
            >
              <span role="status">
                {run.superseded
                  ? "This run was superseded. Start a new brief to continue."
                  : run.phase === "reconciliation_pending"
                    ? "Submission uncertain. Check its status before starting again."
                    : run.phase === "failed" &&
                        choice === "rag" &&
                        run.purpose === "prepare"
                      ? "Preparation failed. Check example availability and access."
                      : `Run ${status}`}
              </span>
              {pendingReview && (
                <Button
                  disabled={
                    busy ||
                    polling ||
                    (run.purpose === "recovery_prepare" && dirty)
                  }
                  onClick={() => void perform(review)}
                >
                  Review sources
                </Button>
              )}
              {(active || needsResult) && !polling && (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setError("");
                    setPolling(true);
                  }}
                >
                  Refresh status
                </Button>
              )}
              {active && run.phase !== "reconciliation_pending" && (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      const next = await api.cancel(run);
                      update(next);
                      setPolling(next.phase === "completed");
                    })
                  }
                >
                  Cancel run
                </Button>
              )}
            </div>
          )}
          {preview && (!posts.length || run?.purpose === "recovery_prepare") ? (
            <div className="form-panel" style={stack}>
              <h3>2. Review sources</h3>
              <div>
                <strong>{preview.brief.topic}</strong>
                <p>
                  {preview.brief.audience} · {preview.brief.objective}
                </p>
                <p>{preview.brief.takeaway}</p>
              </div>
              <div>
                {preview.facts.map((f) => (
                  <p key={f.statement}>
                    {f.statement} {f.qualifiers.join(" · ")}
                  </p>
                ))}
              </div>
              {preview.rules.length > 0 && (
                <div>
                  <span className="label">Rules</span>
                  {preview.rules.map((rule) => (
                    <p key={rule.externalText ?? rule.enforcement}>
                      {rule.externalText ??
                        "A private rule will be checked locally."}
                    </p>
                  ))}
                </div>
              )}
              {preview.examples.length > 0 && (
                <div>
                  <span className="label">Examples for inspiration</span>
                  <p>
                    Use the structure for inspiration. These posts do not
                    support claims about your brand.
                  </p>
                  {preview.examples.map((example, index) => (
                    <div key={example.sourceId} style={{ marginTop: 12 }}>
                      <p style={{ whiteSpace: "pre-wrap" }}>{example.body}</p>
                      {!contextId && run?.purpose === "prepare" && (
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={exclusions.includes(example.sourceId)}
                            disabled={
                              locked ||
                              (exclusions.length >= 100 &&
                                !exclusions.includes(example.sourceId))
                            }
                            onChange={(event) =>
                              setExclusions(
                                event.target.checked
                                  ? [...exclusions, example.sourceId]
                                  : exclusions.filter(
                                      (id) => id !== example.sourceId,
                                    ),
                              )
                            }
                          />
                          Exclude example {index + 1}
                        </label>
                      )}
                    </div>
                  ))}
                  {requiresPreparation && (
                    <p>
                      Changes require a new quote and review. Retrieval needs at
                      least two eligible examples.
                    </p>
                  )}
                </div>
              )}
              <div style={row}>
                {run?.purpose === "recovery_prepare" ? (
                  <Button
                    disabled={locked || dirty}
                    onClick={() => void perform(confirm)}
                  >
                    Confirm and adopt
                  </Button>
                ) : requiresPreparation ? (
                  <Button
                    disabled={locked}
                    onClick={() => {
                      setPreview(undefined);
                      setRun(undefined);
                      setError("");
                    }}
                  >
                    Return to brief with exclusions
                  </Button>
                ) : !contextId ? (
                  <Button
                    className="dark"
                    disabled={locked}
                    onClick={() => void perform(confirm)}
                  >
                    Confirm sources
                  </Button>
                ) : (
                  <Button
                    className="dark"
                    disabled={locked}
                    onClick={() => price(() => api.generate(contextId))}
                  >
                    Get generation quote
                  </Button>
                )}
              </div>
            </div>
          ) : null}

          {posts.length > 0 && selection && (
            <>
              <div style={{ ...row, justifyContent: "space-between" }}>
                <h3>3. Choose a post</h3>
                <Button disabled={locked} onClick={() => void perform(refresh)}>
                  Refresh drafts
                </Button>
              </div>
              <div style={grid}>
                {posts.map((post) => {
                  const draft = drafts[post.variantId],
                    text = draft?.body ?? post.body;
                  const changed = !!draft && draft.base !== post.revisionId;
                  const chosen = selected?.variantId === post.variantId;
                  return (
                    <div
                      key={post.variantId}
                      className="form-panel"
                      style={{
                        minWidth: 0,
                        borderColor: chosen ? "var(--accent)" : undefined,
                      }}
                    >
                      <div style={{ ...row, justifyContent: "space-between" }}>
                        <span className="label">
                          {chosen ? "Selected" : `Draft ${post.slot}`}
                        </span>
                        <strong
                          style={{
                            fontSize: 13,
                            color:
                              post.check === "valid"
                                ? "var(--ink)"
                                : "var(--accent)",
                          }}
                        >
                          {draft
                            ? "Unsaved"
                            : post.accepted
                              ? "Accepted"
                              : post.check}
                        </strong>
                      </div>
                      <ReviewedDraft
                        label={`Post ${post.slot}`}
                        profile={profile}
                        value={text}
                        disabled={busy || !!ticket}
                        onChange={(value) => changeDraft(post, value)}
                      />
                      <small className="muted">
                        {Array.from(text).length} /{" "}
                        {sources.platform === "x" ? 280 : 3000}
                      </small>
                      {changed && (
                        <p>
                          The saved revision changed. Keep your text or discard
                          the edit.
                        </p>
                      )}
                      <div style={{ ...row, marginTop: 12 }}>
                        {draft ? (
                          <>
                            {changed ? (
                              <Button
                                disabled={locked}
                                onClick={() =>
                                  setDrafts({
                                    ...drafts,
                                    [post.variantId]: {
                                      ...draft,
                                      base: post.revisionId,
                                    },
                                  })
                                }
                              >
                                Keep my edit
                              </Button>
                            ) : (
                              <Button
                                disabled={locked}
                                onClick={() =>
                                  void perform(async () => {
                                    const revision = await api.edit(
                                      post,
                                      text,
                                      selection.version,
                                    );
                                    verifyRevision(revision, post, selection);
                                    setSelection(revision.selection);
                                    setPosts((old) =>
                                      old.map((p) =>
                                        p.variantId === post.variantId
                                          ? {
                                              ...p,
                                              ...revision,
                                              body: text,
                                              accepted: false,
                                              check: "unchecked",
                                            }
                                          : p,
                                      ),
                                    );
                                    changeDraft(post, post.body);
                                  })
                                }
                              >
                                Save changes
                              </Button>
                            )}
                            <Button
                              disabled={busy}
                              onClick={() => changeDraft(post, post.body)}
                            >
                              Discard changes
                            </Button>
                          </>
                        ) : (
                          !chosen && (
                            <Button
                              disabled={!!actionsDisabled}
                              onClick={() =>
                                void perform(async () => {
                                  const next = await api.select(
                                    selection.setId,
                                    post.revisionId,
                                    selection.version,
                                  );
                                  if (next.variantId !== post.variantId)
                                    throw new SocialApiError(
                                      "SELECTION_CONFLICT",
                                    );
                                  setSelection(next.selection);
                                  setPosts((old) =>
                                    old.map((p) => ({ ...p, accepted: false })),
                                  );
                                  setInstruction("");
                                })
                              }
                            >
                              Select post {post.slot}
                            </Button>
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              {selected && (
                <div className="form-panel" style={stack}>
                  <h3>
                    Post {selected.slot} ·{" "}
                    {selected.accepted ? "Accepted" : "Review"}
                  </h3>
                  {selected.check === "blocked" && (
                    <strong role="status">
                      Validation blocked. Edit this post and validate again.
                    </strong>
                  )}
                  <div style={row}>
                    {!selected.accepted && (
                      <Button
                        className="dark"
                        disabled={!canUse}
                        onClick={() =>
                          void perform(async () => {
                            const next = await api.accept(
                              selected.revisionId,
                              selection.version,
                            );
                            if (
                              next.revisionId !== selected.revisionId ||
                              next.setId !== selection.setId ||
                              next.variantId !== selected.variantId ||
                              !sameSelection(next.selection, selection)
                            )
                              throw new SocialApiError("SELECTION_CONFLICT");
                            setPosts((old) =>
                              old.map((p) =>
                                p.revisionId === selected.revisionId
                                  ? { ...p, accepted: true }
                                  : p,
                              ),
                            );
                          })
                        }
                      >
                        Accept revision
                      </Button>
                    )}
                    {(["copy", "export"] as const).map((action) => (
                      <Button
                        key={action}
                        disabled={!canUse || !selected.accepted}
                        onClick={() =>
                          void perform(async () => {
                            await api.output(action, selection, selected.body);
                            setMessage(
                              action === "copy"
                                ? "Copied to clipboard"
                                : "Text download started",
                            );
                          })
                        }
                      >
                        {action === "copy" ? "Copy post" : "Export text"}
                      </Button>
                    ))}
                    <Button
                      disabled={!!actionsDisabled}
                      onClick={() =>
                        price(() =>
                          api.check(selected.revisionId, selection.version),
                        )
                      }
                    >
                      Get validation quote
                    </Button>
                  </div>
                  {context?.use === "generation" && !selected.historical && (
                    <div>
                      <label>
                        Refinement instruction
                        <input
                          type="text"
                          value={instruction}
                          disabled={locked}
                          maxLength={2000}
                          onChange={(e) => setInstruction(e.target.value)}
                        />
                      </label>
                      <Button
                        disabled={!!actionsDisabled || !instruction.trim()}
                        onClick={() =>
                          price(() =>
                            api.generate(context.id, {
                              revisionId: selected.revisionId,
                              expectedSelectionVersion: selection.version,
                              instruction,
                            }),
                          )
                        }
                      >
                        Get refinement quote
                      </Button>
                    </div>
                  )}
                  <details>
                    <summary>Refresh historical sources</summary>
                    <p style={{ marginBottom: 12 }}>
                      Keep the wording and inspiration, then review the new
                      facts. Adoption clears acceptance and requires validation.
                    </p>
                    <Button
                      disabled={!!actionsDisabled}
                      onClick={() =>
                        price(() =>
                          api.check(
                            selected.revisionId,
                            selection.version,
                            true,
                          ),
                        )
                      }
                    >
                      Get recovery quote
                    </Button>
                  </details>
                </div>
              )}
            </>
          )}

          {ticket && (
            <div
              style={{
                ...stack,
                borderTop: "1px solid var(--line)",
                paddingTop: 16,
              }}
            >
              <div style={row}>
                <strong>
                  {ticket.units} {ticket.units === "1" ? "credit" : "credits"}
                </strong>
                <small>
                  Quote expires {new Date(ticket.expiresAt).toLocaleString()}
                </small>
              </div>
              <label className="checkbox-row" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={consent}
                  disabled={busy}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                I approve this cost and processing
              </label>
              <div style={row}>
                <Button
                  className="dark"
                  disabled={!consent || busy}
                  onClick={() => void perform(submit)}
                >
                  {start[ticket.purpose]}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setTicket(undefined);
                    setConsent(false);
                  }}
                >
                  Dismiss quote
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      {error && (
        <div className="inline-notice" role="alert">
          {error}
        </div>
      )}
      {message && <div role="status">{message}</div>}
      <div>
        {sources && posts.length > 0 && (
          <Button
            disabled={locked || dirty}
            onClick={() => {
              remember();
              close();
            }}
          >
            Start new brief
          </Button>
        )}
        <Button
          disabled={
            busy || (!!sources && (active || polling)) || dirty || restore
          }
          onClick={close}
        >
          Close editor
        </Button>
      </div>
    </>
  );
}
