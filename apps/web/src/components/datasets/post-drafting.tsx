"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import type {
  SocialPostDraft,
  SocialPostJob,
} from "@/modules/creative/social-posts/presentation/contracts";
import { libraryRequest } from "./library-client";
import type { LibraryPost } from "./post-library";
import styles from "./post-library.module.css";

type StructureSection = {
  id?: string;
  role: string;
  purpose?: string;
  quote?: string;
  text?: string;
  format?: string;
};
type Prefill = {
  brandKit: {
    version: number;
    assertions: Array<{ id: string; text: string; source: string }>;
    voice?: string;
    audience?: string;
    rules?: string[];
  };
  allowance?: { used: number; limit: number };
  confirmationRequired: boolean;
  reference?: {
    proposedStructure: StructureSection[];
    needsCondensation: boolean;
  };
};
type SavedDraft = Pick<SocialPostDraft, "id" | "brief" | "updatedAt">;
type Brief = {
  audience: string;
  topic: string;
  objective: string;
  takeaway: string;
};
const briefLabels: Record<keyof Brief, string> = {
  audience: "Who is this for?",
  topic: "What do you want to say?",
  objective: "What should the reader do?",
  takeaway: "What should the reader remember?",
};
const findingNames: Record<string, string> = {
  LENGTH_LIMIT: "Shorten this post to 280 characters.",
  UNSUPPORTED_CLAIM: "A claim needs supporting company context.",
  SOURCE_COPY: "This wording is too close to the reference.",
  SEMANTIC_SOURCE_COPY:
    "This draft follows the source's distinctive content too closely.",
  MANDATORY_RULE: "A company writing rule needs attention.",
  STRUCTURE_MISMATCH: "The draft does not follow the confirmed structure.",
  EMPTY_TEXT: "Add post text before validating.",
  URL_NOT_PERMITTED: "Use a link confirmed in your company context.",
  UNRESOLVED_TEMPLATE: "Replace the remaining placeholder text.",
  CLAIM_SCOPE_MISMATCH: "A claim is attributed to the wrong company or person.",
};
function findings(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const data = value as {
    findings?: Array<string | { code?: string; message?: string }>;
    errors?: string[];
    status?: string;
    valid?: boolean;
    passed?: boolean;
    structureFidelity?: { notes?: string[] };
  };
  const values = (data.findings ?? data.errors ?? []).map((f) =>
    typeof f === "string"
      ? (findingNames[f] ?? f.replaceAll("_", " ").toLowerCase())
      : (f.message ?? findingNames[f.code ?? ""] ?? "This draft needs review."),
  );
  values.push(...(data.structureFidelity?.notes ?? []));
  if ((data.valid === false || data.passed === false) && !values.length)
    values.push("This draft needs changes before acceptance.");
  return values;
}
function sections(value: unknown): StructureSection[] {
  if (Array.isArray(value))
    return value.filter(
      (x) => x && typeof x === "object" && typeof x.role === "string",
    );
  if (value && typeof value === "object" && "sections" in value)
    return sections(value.sections);
  if (value && typeof value === "object" && "structureFidelity" in value)
    return sections(value.structureFidelity);
  return [];
}

export default function PostDrafting({
  post,
  datasetWorkspaceId,
  initialTopic = "",
  onDirtyChange,
}: {
  post?: LibraryPost;
  datasetWorkspaceId: string;
  initialTopic?: string;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const identity = useWorkspace();
  const workspaceId = identity.selectedWorkspace?.id;
  const [allowance, setAllowance] = useState<{
    used: number;
    limit: number;
  } | null>(null);
  const [prefill, setPrefill] = useState<Prefill | null>(null);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [additional, setAdditional] = useState("");
  const [voice, setVoice] = useState("");
  const [supportingContext, setSupportingContext] = useState({
    companyName: "",
    businessSummary: "",
    personalExperience: "",
    customerResult: "",
    metric: "",
  });
  const [brief, setBrief] = useState<Brief>({
    audience: "",
    topic: initialTopic.slice(0, 500),
    objective: "",
    takeaway: "",
  });
  const [structureConfirmed, setStructureConfirmed] = useState(false);
  const [draft, setDraft] = useState<SocialPostDraft | null>(null);
  const [saved, setSaved] = useState<SavedDraft[]>([]);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const [refinements, setRefinements] = useState<Record<number, string>>({});
  const [job, setJob] = useState<SocialPostJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const draftRef = useRef<HTMLElement>(null);
  const ready =
    identity.status === "ready" &&
    Boolean(workspaceId) &&
    Boolean(datasetWorkspaceId);
  const postId = post?.id;
  const jobId = job?.id;
  const jobState = job?.state;

  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    generation.current++;
    setDraft(null);
    setPrefill(null);
    setAllowance(null);
    setSaved([]);
    setEdits({});
    setJob(null);
    setBusy(false);
    setConfirmed([]);
    setAdditional("");
    setVoice("");
    setBrief({
      audience: "",
      topic: initialTopic.slice(0, 500),
      objective: "",
      takeaway: "",
    });
    setSupportingContext({
      companyName: "",
      businessSummary: "",
      personalExperience: "",
      customerResult: "",
      metric: "",
    });
    setStructureConfirmed(false);
    setError("");
    if (ready && workspaceId) {
      setLoading(true);
      const query = new URLSearchParams({ workspaceId });
      libraryRequest<{ items: SavedDraft[] }>(
        `/api/creative/social-posts/drafts?${query}`,
        { signal: abort.signal },
      )
        .then((r) => {
          if (!abort.signal.aborted) setSaved(r.items);
        })
        .catch((e) => {
          if (!abort.signal.aborted) setError(e.message);
        });
      if (postId)
        libraryRequest<Prefill>("/api/creative/social-posts/context", {
          method: "POST",
          signal: abort.signal,
          body: JSON.stringify({ workspaceId, sourcePostId: postId }),
        })
          .then((r) => {
            if (!abort.signal.aborted) {
              setPrefill(r);
              setAllowance(r.allowance ?? null);
              setConfirmed([]);
              setStructureConfirmed(false);
              setVoice(r.brandKit.voice ?? "");
              setBrief((current) => ({
                ...current,
                audience: r.brandKit.audience ?? current.audience,
              }));
            }
          })
          .catch((e) => {
            if (!abort.signal.aborted) setError(e.message);
          })
          .finally(() => {
            if (!abort.signal.aborted) setLoading(false);
          });
      else setLoading(false);
    }
    return () => {
      abort.abort();
      generation.current++;
    };
  }, [workspaceId, ready, postId, initialTopic]);

  const request = useCallback(async function request<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const captured = generation.current;
    const value = await libraryRequest<T>(
      `/api/creative/social-posts/${path}`,
      {
        method,
        signal: controller.current?.signal,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    if (captured !== generation.current || controller.current?.signal.aborted)
      throw new DOMException("Company workspace changed.", "AbortError");
    return value;
  }, []);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    const captured = generation.current;
    try {
      await action();
    } catch (e) {
      if (
        captured === generation.current &&
        !(e instanceof DOMException && e.name === "AbortError")
      )
        setError(
          e instanceof Error ? e.message : "The draft could not be updated.",
        );
    } finally {
      if (captured === generation.current) setBusy(false);
    }
  }
  const show = useCallback((value: SocialPostDraft) => {
    setDraft(value);
    setEdits(Object.fromEntries(value.slots.map((s) => [s.slot, s.text])));
  }, []);
  const reload = useCallback(
    async (id: string) => {
      const value = await request<{
        draft: SocialPostDraft;
        latestJob?: SocialPostJob | null;
        allowance?: { used: number; limit: number };
      }>(`drafts/${id}?workspaceId=${workspaceId}`);
      show(value.draft);
      if (value.allowance) setAllowance(value.allowance);
      setJob(value.latestJob ?? null);
    },
    [request, show, workspaceId],
  );
  async function openDraft(id: string) {
    await reload(id);
    draftRef.current?.focus();
  }
  async function queue(path: string, body: object) {
    const value = await request<{ job: SocialPostJob }>(path, "POST", body);
    setJob(value.job);
    setNotice(
      "Drafting is queued. Your saved context stays available while the worker prepares and checks the alternatives.",
    );
  }
  useEffect(() => {
    if (!jobId || !jobState || !["pending", "running"].includes(jobState))
      return;
    const abort = new AbortController();
    let attempts = 0;
    let reading = false;
    const timer = setInterval(async () => {
      if (reading) return;
      if (attempts++ >= 40) {
        clearInterval(timer);
        setNotice(
          "This job is still in progress. Check its status again shortly.",
        );
        return;
      }
      reading = true;
      try {
        const current = await libraryRequest<{ job: SocialPostJob }>(
          `/api/creative/social-posts/jobs/${jobId}?workspaceId=${workspaceId}`,
          { signal: abort.signal },
        );
        if (abort.signal.aborted) return;
        setJob(current.job);
        if (!["pending", "running"].includes(current.job.state)) {
          clearInterval(timer);
          if (current.job.state === "succeeded") {
            await reload(current.job.draftId);
            setNotice("Your alternatives are ready to review.");
          } else
            setError(
              current.job.error ??
                "This model attempt could not finish. Your saved draft has been preserved.",
            );
        }
      } catch (e) {
        if (!abort.signal.aborted) {
          clearInterval(timer);
          setError(
            e instanceof Error ? e.message : "Job status is unavailable.",
          );
        }
      } finally {
        reading = false;
      }
    }, 1500);
    return () => {
      clearInterval(timer);
      abort.abort();
    };
  }, [jobId, jobState, workspaceId, reload]);
  const pending = Boolean(job && ["pending", "running"].includes(job.state));
  const unsaved = Boolean(draft?.slots.some((s) => edits[s.slot] !== s.text));
  const contextDirty =
    !draft &&
    Boolean(
      confirmed.length ||
        additional ||
        structureConfirmed ||
        Object.values(supportingContext).some(Boolean) ||
        brief.topic !== initialTopic.slice(0, 500) ||
        brief.audience !== (prefill?.brandKit.audience ?? "") ||
        brief.objective ||
        brief.takeaway ||
        voice !== (prefill?.brandKit.voice ?? ""),
    );
  useEffect(() => {
    onDirtyChange?.(unsaved || contextDirty);
  }, [onDirtyChange, unsaved, contextDirty]);

  return (
    <section
      className={styles.drafting}
      aria-label={post ? "Draft for my company" : "Saved company drafts"}
    >
      <h3>{post ? "Make this format yours" : "Your company drafts"}</h3>
      <p>
        Use your company’s facts and voice. Reference authors’ experiences and
        results stay with their original posts.
      </p>
      {allowance && (
        <p className={styles.hint}>
          Pilot model calls: {allowance.used} / {allowance.limit}. Generation
          and validation share this allowance.
        </p>
      )}
      <label>
        Company workspace
        <select
          value={workspaceId ?? ""}
          disabled={busy || pending}
          onChange={(e) => {
            if (e.target.value) void identity.selectWorkspace(e.target.value);
          }}
        >
          <option value="">Choose a company workspace</option>
          {identity.workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
      {!ready && (
        <p>
          Choose an authorized company workspace to confirm its Brand Kit
          context and view saved drafts.
        </p>
      )}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className={styles.notice}>
          {notice}
        </p>
      )}
      {loading && <p role="status">Loading company context…</p>}
      {post && ready && !loading && !prefill && (
        <p>
          Check that this company has a configured pilot and a binding to this
          post library. You can update company details in{" "}
          <Link href="/brand">Brand Kit</Link>.
        </p>
      )}
      {post && prefill && !draft && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const created = await request<{ draft: SocialPostDraft }>(
                "drafts",
                "POST",
                {
                  workspaceId,
                  sourcePostId: post.id,
                  expectedSourceRevision: post.revision_id,
                  expectedAnalysisId: post.analysis?.id ?? null,
                  expectedBrandVersion: prefill.brandKit.version,
                  confirmedAssertions: [
                    ...new Set([
                      ...confirmed,
                      ...(supportingContext.companyName.trim()
                        ? ["companyName"]
                        : []),
                      ...(supportingContext.businessSummary.trim()
                        ? ["businessSummary"]
                        : []),
                    ]),
                  ],
                  supportingContext,
                  additionalAssertions: additional
                    .split("\n")
                    .map((s) => s.trim())
                    .filter(Boolean),
                  brief,
                  voice,
                  structureConfirmed,
                  ...(prefill.reference?.needsCondensation
                    ? {
                        condensedRoles: prefill.reference.proposedStructure.map(
                          (s) => s.role,
                        ),
                      }
                    : {}),
                },
              );
              show(created.draft);
              setSaved((items) => [
                created.draft,
                ...items.filter((s) => s.id !== created.draft.id),
              ]);
              await queue(`drafts/${created.draft.id}/generate`, {
                workspaceId,
              });
            });
          }}
        >
          <fieldset>
            <legend>Confirm company facts for this draft</legend>
            <p>
              Select only facts that support public claims. This does not change
              your Brand Kit.
            </p>
            {prefill.brandKit.assertions.map((assertion) => (
              <label className={styles.checkbox} key={assertion.id}>
                <input
                  type="checkbox"
                  checked={confirmed.includes(assertion.id)}
                  onChange={(e) => {
                    setConfirmed(
                      e.target.checked
                        ? [...confirmed, assertion.id]
                        : confirmed.filter((id) => id !== assertion.id),
                    );
                    if (
                      e.target.checked &&
                      (assertion.id === "companyName" ||
                        assertion.id === "businessSummary")
                    )
                      setSupportingContext((current) => ({
                        ...current,
                        [assertion.id]: "",
                      }));
                  }}
                />
                <span>{assertion.text}</span>
              </label>
            ))}
          </fieldset>
          {!confirmed.includes("companyName") && (
            <label>
              Company name for this draft
              <input
                required
                value={supportingContext.companyName}
                maxLength={200}
                onChange={(e) =>
                  setSupportingContext({
                    ...supportingContext,
                    companyName: e.target.value,
                  })
                }
              />
            </label>
          )}
          {!confirmed.includes("businessSummary") && (
            <label>
              Business summary for this draft
              <textarea
                required
                value={supportingContext.businessSummary}
                maxLength={1000}
                onChange={(e) =>
                  setSupportingContext({
                    ...supportingContext,
                    businessSummary: e.target.value,
                  })
                }
              />
            </label>
          )}
          {Boolean(prefill.brandKit.rules?.length) && (
            <div>
              <h4>Company writing rules</h4>
              <ul>
                {prefill.brandKit.rules?.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
              <p>These rules apply to every alternative.</p>
            </div>
          )}
          <label>
            Additional confirmed facts or experiences
            <textarea
              value={additional}
              onChange={(e) => setAdditional(e.target.value)}
              maxLength={10000}
              placeholder="One fact per line. Include any personal experience, customer result or metric the new post needs."
            />
          </label>
          {post.analysis?.payload.requires.length ? (
            <p className={styles.notice}>
              This format uses{" "}
              {post.analysis.payload.requires
                .map((r) => r.replaceAll("_", " "))
                .join(", ")}
              . Supply your own support, or choose a format that does not
              require it.
            </p>
          ) : null}
          {post.analysis?.payload.requires.includes("personal_experience") && (
            <label>
              Your personal experience
              <textarea
                required
                value={supportingContext.personalExperience}
                maxLength={1000}
                onChange={(e) =>
                  setSupportingContext({
                    ...supportingContext,
                    personalExperience: e.target.value,
                  })
                }
                placeholder="Describe what you actually experienced, and who the post should speak as."
              />
            </label>
          )}
          {post.analysis?.payload.requires.includes("customer_result") && (
            <label>
              Your supported customer result
              <textarea
                required
                value={supportingContext.customerResult}
                maxLength={1000}
                onChange={(e) =>
                  setSupportingContext({
                    ...supportingContext,
                    customerResult: e.target.value,
                  })
                }
                placeholder="Provide the result and its attribution. Do not reuse the reference author's result."
              />
            </label>
          )}
          {post.analysis?.payload.requires.includes("metric") && (
            <label>
              Your supported metric
              <textarea
                required
                value={supportingContext.metric}
                maxLength={1000}
                onChange={(e) =>
                  setSupportingContext({
                    ...supportingContext,
                    metric: e.target.value,
                  })
                }
                placeholder="Include the number, units, timeframe and any qualifications."
              />
            </label>
          )}
          {(Object.keys(briefLabels) as Array<keyof Brief>).map((name) => (
            <label key={name}>
              {briefLabels[name]}
              <textarea
                required
                maxLength={name === "takeaway" ? 1000 : 500}
                rows={2}
                value={brief[name]}
                onChange={(e) => setBrief({ ...brief, [name]: e.target.value })}
              />
            </label>
          ))}
          <label>
            Voice and style
            <textarea
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              maxLength={1000}
              placeholder="For example, direct, warm and practical. Avoid jargon."
            />
          </label>
          <div className={styles.structurePreview}>
            <h4>
              {prefill.reference?.needsCondensation
                ? "Shortened structure for a single X post"
                : "Structure to follow"}
            </h4>
            <ol>
              {(
                prefill.reference?.proposedStructure ??
                post.analysis?.payload.sections ??
                []
              ).map((s) => (
                <li key={s.id ?? `${s.role}:${s.quote ?? s.purpose ?? ""}`}>
                  <strong>{s.role}</strong>
                  {s.purpose && ` · ${s.purpose}`}
                </li>
              ))}
            </ol>
            <p>Three original alternatives, each at most 280 characters.</p>
          </div>
          <label className={styles.checkbox}>
            <input
              required
              type="checkbox"
              checked={structureConfirmed}
              onChange={(e) => setStructureConfirmed(e.target.checked)}
            />
            <span>
              I confirm the selected company facts and this structure for the
              draft.
            </span>
          </label>
          <button
            className={styles.primary}
            type="submit"
            disabled={busy || pending || !structureConfirmed}
          >
            {busy
              ? "Saving confirmed context…"
              : "Save context and draft three alternatives"}
          </button>
        </form>
      )}
      {job && (
        <div className={styles.job} role="status">
          <span>
            {job.state === "pending"
              ? "Queued"
              : job.state === "running"
                ? "Preparing and checking drafts"
                : job.state === "succeeded"
                  ? "Drafting complete"
                  : "Drafting needs attention"}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const value = await request<{ job: SocialPostJob }>(
                  `jobs/${job.id}?workspaceId=${workspaceId}`,
                );
                setJob(value.job);
                if (value.job.state === "succeeded")
                  await reload(value.job.draftId);
              })
            }
          >
            Check status
          </button>
        </div>
      )}
      {draft && (
        <section tabIndex={-1} ref={draftRef} aria-label="Draft alternatives">
          <div className={styles.titleRow}>
            <h4>{draft.brief.topic || "Saved draft"}</h4>
            <button
              type="button"
              disabled={busy || pending || unsaved}
              onClick={() => {
                setDraft(null);
                setJob(null);
              }}
            >
              Back to company context
            </button>
          </div>
          {unsaved && (
            <p className={styles.notice}>
              You have unsaved edits. Save each changed alternative before
              validating or regenerating.
            </p>
          )}
          {draft.sourceStatus === "revoked" && (
            <p className={styles.error}>
              The reference is no longer available for reuse. Your historical
              draft text is preserved; choose an eligible reference to draft
              again.
            </p>
          )}
          <details className={styles.patterns}>
            <summary>Confirmed company context</summary>
            <ul>
              {draft.context.assertions.map((a) => (
                <li key={a.id}>{a.text}</li>
              ))}
            </ul>
            <p>Audience: {draft.brief.audience}</p>
            <p>Voice: {draft.voice || "Plain and clear"}</p>
          </details>
          <div className={styles.comparison}>
            <div>
              <h4>Reference format</h4>
              <ol>
                {sections(draft.structure).map((s) => (
                  <li key={s.id ?? `${s.role}:${s.quote ?? s.purpose ?? ""}`}>
                    {s.role}
                    {s.purpose ? ` · ${s.purpose}` : ""}
                  </li>
                ))}
              </ol>
            </div>
            <div>
              <h4>Your message</h4>
              <p>{draft.brief.takeaway}</p>
              <p>Reader response: {draft.brief.objective}</p>
            </div>
          </div>
          {draft.slots.every((slot) => !slot.text.trim()) && !pending && (
            <button
              type="button"
              disabled={busy || draft.sourceStatus === "revoked"}
              onClick={() =>
                void run(() =>
                  queue(`drafts/${draft.id}/generate`, { workspaceId }),
                )
              }
            >
              Generate alternatives
            </button>
          )}
          {draft.slots.map((slot) => {
            const text = edits[slot.slot] ?? slot.text;
            const changed = text !== slot.text;
            const issues = findings(slot.validation);
            return (
              <article
                key={`${draft.id}-${slot.slot}`}
                className={styles.variant}
              >
                <div className={styles.titleRow}>
                  <h4>Alternative {slot.slot}</h4>
                  <span
                    className={
                      Array.from(text).length > 280
                        ? styles.overLimit
                        : styles.count
                    }
                  >
                    {Array.from(text).length} / 280
                  </span>
                </div>
                <label>
                  Post text
                  <textarea
                    aria-label={`Alternative ${slot.slot} post text`}
                    value={text}
                    disabled={busy || pending}
                    rows={5}
                    maxLength={12000}
                    onChange={(e) =>
                      setEdits({ ...edits, [slot.slot]: e.target.value })
                    }
                  />
                </label>
                <div className={styles.badges}>
                  <span>
                    {changed
                      ? "Unsaved changes"
                      : slot.acceptedAt
                        ? "Accepted"
                        : slot.validation
                          ? issues.length
                            ? "Changes required"
                            : "Checked; ready for review"
                          : "Validation required"}
                  </span>
                </div>
                {issues.length > 0 && (
                  <ul className={styles.findings}>
                    {[...new Set(issues)].map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                )}
                {sections(slot.validation).length > 0 && (
                  <div className={styles.comparison}>
                    <div>
                      <h5>Reference breakdown</h5>
                      <ol className={styles.sections}>
                        {sections(draft.structure).map((s, index) => (
                          <li key={s.id ?? `${s.role}:${index}`}>
                            <strong>{s.role}</strong>
                            <p>{s.purpose}</p>
                            {draft.sourceStatus !== "revoked" && (
                              <blockquote>{s.quote}</blockquote>
                            )}
                            <small>{s.format}</small>
                          </li>
                        ))}
                      </ol>
                    </div>
                    <div>
                      <h5>Draft breakdown{changed ? " · saved text" : ""}</h5>
                      <ol className={styles.sections}>
                        {sections(slot.validation).map((s, index) => (
                          <li key={s.id ?? `${s.role}:${index}`}>
                            <strong>{s.role}</strong>
                            <p>{s.quote ?? s.text}</p>
                            <small>{s.format}</small>
                          </li>
                        ))}
                      </ol>
                    </div>
                  </div>
                )}
                <div className={styles.tools}>
                  <button
                    type="button"
                    disabled={busy || pending || !changed}
                    onClick={() =>
                      void run(async () => {
                        const value = await request<{ draft: SocialPostDraft }>(
                          `drafts/${draft.id}/slots/${slot.slot}`,
                          "PATCH",
                          {
                            workspaceId,
                            text,
                            expectedRevision: slot.revision,
                          },
                        );
                        setDraft(value.draft);
                        setEdits((current) => ({
                          ...current,
                          [slot.slot]:
                            value.draft.slots.find((s) => s.slot === slot.slot)
                              ?.text ?? text,
                        }));
                        setNotice(
                          "Text saved. Validate this revision before accepting it.",
                        );
                      })
                    }
                  >
                    Save edit
                  </button>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      pending ||
                      unsaved ||
                      draft.sourceStatus === "revoked"
                    }
                    onClick={() =>
                      void run(async () => {
                        await request(`drafts/${draft.id}/validate`, "POST", {
                          workspaceId,
                          slot: slot.slot,
                        });
                        await reload(draft.id);
                      })
                    }
                  >
                    Validate this draft
                  </button>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      pending ||
                      unsaved ||
                      !slot.validation ||
                      issues.length > 0 ||
                      draft.sourceStatus === "revoked"
                    }
                    onClick={() =>
                      void run(async () => {
                        await request(`drafts/${draft.id}/accept`, "POST", {
                          workspaceId,
                          slot: slot.slot,
                          expectedRevision: slot.revision,
                        });
                        await reload(draft.id);
                        setNotice("This exact text revision is accepted.");
                      })
                    }
                  >
                    Accept this draft
                  </button>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      unsaved ||
                      !slot.acceptedAt ||
                      draft.sourceStatus === "revoked"
                    }
                    onClick={() =>
                      void run(async () => {
                        const value = await request<{ text: string }>(
                          `drafts/${draft.id}/export`,
                          "POST",
                          { workspaceId, slot: slot.slot },
                        );
                        try {
                          await navigator.clipboard.writeText(value.text);
                          setNotice("Accepted post copied.");
                        } catch {
                          setNotice(
                            "Clipboard access was unavailable. Use Download text or select your accepted post text.",
                          );
                        }
                      })
                    }
                  >
                    Copy accepted text
                  </button>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      unsaved ||
                      !slot.acceptedAt ||
                      draft.sourceStatus === "revoked"
                    }
                    onClick={() =>
                      void run(async () => {
                        const value = await request<{ text: string }>(
                          `drafts/${draft.id}/export`,
                          "POST",
                          { workspaceId, slot: slot.slot },
                        );
                        const url = URL.createObjectURL(
                          new Blob([value.text], {
                            type: "text/plain;charset=utf-8",
                          }),
                        );
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `post-alternative-${slot.slot}.txt`;
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                      })
                    }
                  >
                    Download text
                  </button>
                </div>
                <label>
                  Refine this alternative
                  <input
                    value={refinements[slot.slot] ?? ""}
                    maxLength={1500}
                    placeholder="For example, make the hook more direct"
                    onChange={(e) =>
                      setRefinements({
                        ...refinements,
                        [slot.slot]: e.target.value,
                      })
                    }
                  />
                </label>
                <button
                  type="button"
                  disabled={
                    busy ||
                    pending ||
                    unsaved ||
                    !refinements[slot.slot]?.trim() ||
                    draft.sourceStatus === "revoked"
                  }
                  onClick={() =>
                    void run(() =>
                      queue(`drafts/${draft.id}/refine`, {
                        workspaceId,
                        slot: slot.slot,
                        instructions: refinements[slot.slot],
                      }),
                    )
                  }
                >
                  Regenerate this alternative
                </button>
              </article>
            );
          })}
        </section>
      )}
      {saved.length > 0 && (
        <details open={!post} className={styles.saved}>
          <summary>Saved drafts ({saved.length})</summary>
          {saved.map((item) => (
            <button
              type="button"
              key={item.id}
              disabled={busy || pending || unsaved}
              onClick={() => void run(() => openDraft(item.id))}
            >
              <strong>{item.brief?.topic || "Company draft"}</strong>
              <span>{new Date(item.updatedAt).toLocaleDateString()}</span>
            </button>
          ))}
        </details>
      )}
    </section>
  );
}
