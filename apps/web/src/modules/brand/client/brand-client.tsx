"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { InfoRow } from "../../../components/fastlane/app";
import { brandFields } from "../../../components/fastlane/data";
import { Button, Icon, Modal, Pills } from "../../../components/fastlane/ui";
import type {
  BrandExtractionSuggestion,
  BrandFieldKey,
  BrandProfile,
  BrandRule,
  Product,
} from "../domain/model";
import { IndustryProfileEditor } from "./industry-profile";
import type {
  BrandMediaUploadPort,
  BrandUploadProgress,
  ReadyBrandUpload,
} from "./media-upload-port";
import {
  BrandMutationKeys,
  type CompletionToken,
  isCompletionCurrent,
  mutationRequestOptions,
  preferNewerRevision,
  refreshAdmissionFailure,
  remainingRetrySeconds,
} from "./mutation-request";
import { PdfReview } from "./pdf-review";

export type BrandRequest = <T>(path: string, init?: RequestInit) => Promise<T>;
export type BrandWorkspace = {
  status: "loading" | "ready" | "signed_out" | "error";
  id: string | null;
  generation: number;
};
type BrandCommandAttempt = ReturnType<BrandMutationKeys["begin"]>;
type PendingPronunciationRecording = {
  workspaceKey: string;
  file: File;
  text: string;
  asset: ReadyBrandUpload | null;
  attempt: BrandCommandAttempt | null;
  rejected?: boolean;
  denied?: boolean;
  reviewedRevision?: number;
};
type MutationResult = {
  profile: BrandProfile;
  result: unknown;
  replayed: boolean;
};
type BrandContextView = {
  observedAt: string;
  promotionExpiresAt: string | null;
  revision: number;
  timezone: string;
  timezoneSource: "workspace" | "utc-fallback";
  promotion: BrandProfile["promotion"];
  pronunciation: BrandProfile["pronunciation"] & { confirmed: boolean };
  media: BrandMediaView[];
  mediaAvailable: boolean;
  mediaNextCursor: string | null;
};
type BrandMediaView = {
  id: string;
  assetId: string;
  assetVersion: string;
  usage: string;
  productId: string | null;
  ordinal: number;
  availability: "ready" | "pending" | "failed" | "unavailable";
  previewUrl: string | null;
  isMain: boolean;
  mimeType: string | null;
  measuredBytes: number | null;
  durationSeconds: number | null;
};
type BrandMediaPage = { items: BrandMediaView[]; nextCursor: string | null };
type BrandMediaOrderReceipt = {
  revision: number;
  result: string[];
  replayed: boolean;
};
type ProductPhotoManagerState = {
  workspaceKey: string;
  instance: number;
  productId: string;
  productName: string;
  revision: number;
  items: BrandMediaView[];
  originalIds: string[];
  loading: boolean;
  saving: boolean;
  error: string;
};
type ProductDemoManagerState = {
  instance: number;
  productId: string;
  productName: string;
  revision: number;
  file: File | null;
  selectionInvalid: boolean;
  asset: ReadyBrandUpload | null;
  attached: BrandMediaView | null;
  loadingSavedDemo: boolean;
  savedDemoError: string;
  uploading: boolean;
  saving: boolean;
  error: string;
};
type RefreshJobView = {
  id: string;
  status:
    | "queued"
    | "running"
    | "succeeded"
    | "failed"
    | "applied"
    | "dismissed";
  jobRevision: number;
  baseKnowledgeRevision: number;
  suggestions: BrandExtractionSuggestion[];
  errorCode: string | null;
};
type PendingRefreshApply = {
  workspaceKey: string;
  jobId: string;
  jobRevision: number;
  selectedIds: string[];
  attempt: BrandCommandAttempt;
  outcome: "pending" | "uncertain" | "conflict" | "acknowledged";
  acknowledgedRevision?: number;
};
type PendingRefreshDismiss = Omit<
  PendingRefreshApply,
  "selectedIds" | "acknowledgedRevision"
>;
type RefreshApplyReceipt = {
  profile?: BrandProfile;
  revision?: number;
  result?: unknown;
  replayed?: boolean;
};
type RefreshQueued = { jobId: string; replayed: boolean; status: "queued" };
type RefreshAdmissionNotice =
  | { key: string; kind: "active_job"; existingJobId: string }
  | { key: string; kind: "rate_limited"; retryAt: number }
  | null;
type CompletionCheck = {
  token: CompletionToken;
  currentInstance: () => number;
};
type BrandMutate = (
  path: string,
  method: string,
  body: Record<string, unknown>,
  completion?: CompletionCheck,
) => Promise<MutationResult | null>;
type ClientProps = {
  workspace: BrandWorkspace;
  request: BrandRequest;
  notify: (message: string) => void;
  mediaUploadPort?: BrandMediaUploadPort;
};

const fieldKeys: Record<string, BrandFieldKey> = {
  Name: "name",
  "What you do": "whatYouDo",
  Country: "country",
  "What you sell": "whatYouSell",
  "Price point": "pricePoint",
  "Why they choose you": "whyChooseYou",
  "Who buys": "whoBuys",
  Niche: "niche",
  Reviews: "reviews",
  Figures: "figures",
  "Stock and dates": "stockAndDates",
  Logo: "logo",
  Colours: "colours",
  "Other links": "otherLinks",
  Assets: "assets",
};

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "The save failed. Your draft is still here; try again.";
}

function refreshSuggestions(value: unknown): BrandExtractionSuggestion[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): BrandExtractionSuggestion[] => {
    if (!item || typeof item !== "object") return [];
    const candidate = item as Record<string, unknown>;
    if (
      typeof candidate.id !== "string" ||
      (candidate.field !== "name" && candidate.field !== "whatYouDo") ||
      typeof candidate.value !== "string" ||
      !candidate.value.trim() ||
      typeof candidate.sourceUrl !== "string" ||
      typeof candidate.retrievedAt !== "string"
    )
      return [];
    try {
      const url = new URL(candidate.sourceUrl);
      if (url.protocol !== "https:" && url.protocol !== "http:") return [];
      if (Number.isNaN(Date.parse(candidate.retrievedAt))) return [];
    } catch {
      return [];
    }
    return [candidate as unknown as BrandExtractionSuggestion];
  });
}

function validReadyUploads(
  value: ReadyBrandUpload[],
  expectedCount: number,
): boolean {
  return (
    value.length === expectedCount &&
    value.every(
      (asset) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
          asset.assetId,
        ) &&
        !!asset.version &&
        !!asset.name &&
        !!asset.mimeType,
    )
  );
}

function verifiedRefreshJob(
  job: RefreshJobView,
  expectedId: string,
): RefreshJobView {
  if (
    job.id !== expectedId ||
    !Number.isSafeInteger(job.jobRevision) ||
    job.jobRevision < 1 ||
    !Number.isSafeInteger(job.baseKnowledgeRevision) ||
    job.baseKnowledgeRevision < 0 ||
    ![
      "queued",
      "running",
      "succeeded",
      "failed",
      "applied",
      "dismissed",
    ].includes(job.status)
  )
    throw Error(
      "The saved refresh result could not be verified. Reload it again.",
    );
  const suggestions = refreshSuggestions(job.suggestions);
  if (new Set(suggestions.map((item) => item.id)).size !== suggestions.length)
    throw Error(
      "The saved refresh result could not be verified. Reload it again.",
    );
  return { ...job, suggestions };
}

function refreshStatusText(status: RefreshJobView["status"]): string {
  switch (status) {
    case "queued":
      return "Queued for refresh.";
    case "running":
      return "Reading the saved website.";
    case "succeeded":
      return "Review the sourced suggestions below.";
    case "failed":
      return "Refresh failed. No brand details were changed.";
    case "applied":
      return "Selected suggestions were applied.";
    case "dismissed":
      return "Refresh result dismissed.";
  }
}

function waitForRefreshPoll(
  signal: AbortSignal,
  milliseconds: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const timer = window.setTimeout(() => resolve(true), milliseconds);
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer);
        resolve(false);
      },
      { once: true },
    );
  });
}

function useBrandProfile({ workspace, request }: ClientProps) {
  const workspaceKey = workspace.id
    ? `${workspace.id}:${workspace.generation}`
    : "";
  const loadAttemptRef = useRef(0);
  const requestRef = useRef(request);
  const activeKeyRef = useRef(workspaceKey);
  const idempotencyKeysRef = useRef(new BrandMutationKeys());
  const [record, setRecord] = useState<{
    key: string;
    profile: BrandProfile;
  } | null>(null);
  const [contextRecord, setContextRecord] = useState<{
    key: string;
    context: BrandContextView;
    receivedAt: number;
  } | null>(null);
  const contextRevisionFloor = useRef({ key: workspaceKey, revision: 0 });
  const readbackLock = useRef(false);
  const [readbackPending, setReadbackPending] = useState(false);
  const lockWritesForReadback = (locked: boolean) => {
    readbackLock.current = locked;
    setReadbackPending(locked);
  };
  const contextAttemptRef = useRef(0);
  const contextFlightRef = useRef<{ key: string; attempt: number } | null>(
    null,
  );
  const [contextRead, setContextRead] = useState({
    key: "",
    loading: false,
    error: "",
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [conflicted, setConflicted] = useState(false);
  const recordRef = useRef(record);
  requestRef.current = request;
  activeKeyRef.current = workspaceKey;

  const reloadContext = useCallback(
    async (key = workspaceKey, replace = false) => {
      if (
        !workspace.id ||
        workspace.status !== "ready" ||
        activeKeyRef.current !== key ||
        (!replace && contextFlightRef.current?.key === key)
      )
        return;
      const attempt = ++contextAttemptRef.current;
      contextFlightRef.current = { key, attempt };
      setContextRecord(null);
      setContextRead({ key, loading: true, error: "" });
      try {
        const context = await requestRef.current<BrandContextView>(
          "/api/brand/:workspaceId/context",
          { method: "GET", cache: "no-store" },
        );
        if (
          activeKeyRef.current !== key ||
          contextAttemptRef.current !== attempt
        )
          return;
        if (Number.isSafeInteger(context.revision) && context.revision >= 0)
          contextRevisionFloor.current = {
            key,
            revision: Math.max(
              contextRevisionFloor.current.key === key
                ? contextRevisionFloor.current.revision
                : 0,
              context.revision,
            ),
          };
        setContextRecord({ key, context, receivedAt: performance.now() });
        setContextRead({ key, loading: false, error: "" });
      } catch {
        if (
          activeKeyRef.current === key &&
          contextAttemptRef.current === attempt
        )
          setContextRead({
            key,
            loading: false,
            error:
              "Brand context could not be loaded. Retry to check current media and confirmation.",
          });
      } finally {
        if (contextFlightRef.current?.attempt === attempt)
          contextFlightRef.current = null;
      }
    },
    [workspace.id, workspace.status, workspaceKey],
  );

  const load = useCallback(
    async (key = workspaceKey) => {
      if (!workspace.id || workspace.status !== "ready") return;
      const attempt = ++loadAttemptRef.current;
      setLoading(true);
      setError("");
      try {
        const profileRequest = requestRef.current<BrandProfile>(
          "/api/brand/:workspaceId/profile",
          { method: "GET", cache: "no-store" },
        );
        void reloadContext(key, true);
        const response = await profileRequest;
        if (
          activeKeyRef.current === key &&
          loadAttemptRef.current === attempt
        ) {
          const current =
            recordRef.current?.key === key ? recordRef.current.profile : null;
          const next = { key, profile: preferNewerRevision(current, response) };
          recordRef.current = next;
          setRecord(next);
          return response;
        }
      } catch (caught) {
        if (activeKeyRef.current === key && loadAttemptRef.current === attempt)
          setError(errorMessage(caught));
      } finally {
        if (activeKeyRef.current === key && loadAttemptRef.current === attempt)
          setLoading(false);
      }
    },
    [workspace.id, workspace.status, workspaceKey, reloadContext],
  );

  useEffect(() => {
    recordRef.current = null;
    contextRevisionFloor.current = { key: workspaceKey, revision: 0 };
    readbackLock.current = false;
    setReadbackPending(false);
    setContextRecord(null);
    setRecord(null);
    setError("");
    setLoading(true);
    setConflicted(false);
    setSaving(false);
    idempotencyKeysRef.current.clear();
    if (workspace.status === "ready" && workspace.id) void load(workspaceKey);
    else setLoading(workspace.status === "loading");
    return () => {
      loadAttemptRef.current += 1;
      contextAttemptRef.current += 1;
      contextFlightRef.current = null;
    };
  }, [load, workspace.id, workspace.status, workspaceKey]);

  const profile = record?.key === workspaceKey ? record.profile : null;
  const context =
    contextRecord?.key === workspaceKey &&
    contextRead.key === workspaceKey &&
    !contextRead.loading &&
    !contextRead.error &&
    contextRecord.context.revision === profile?.revision
      ? contextRecord.context
      : null;
  useEffect(() => {
    // Profile and context load in parallel. Start the expiry clock as soon
    // as context arrives, even if the profile is still awaiting its response.
    if (contextRecord?.key !== workspaceKey) return;
    const { context: observed, receivedAt } = contextRecord;
    if (!observed.promotion || !observed.promotionExpiresAt) return;
    const lifetime =
      Date.parse(observed.promotionExpiresAt) - Date.parse(observed.observedAt);
    if (!Number.isFinite(lifetime) || lifetime <= 0) return;
    const delay = Math.max(0, lifetime - (performance.now() - receivedAt));
    // Longer timers overflow the browser's signed 32-bit delay.
    const timer = window.setTimeout(
      () => void reloadContext(),
      Math.min(delay, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [contextRecord, reloadContext, workspaceKey]);
  const command = async <T,>(
    path: string,
    method: string,
    body: Record<string, unknown>,
    expectedRevision: number,
    completion?: {
      token: CompletionToken;
      currentInstance: () => number;
      attempt?: BrandCommandAttempt;
      safeError?: string;
      exactRetry?: boolean;
    },
  ): Promise<T | null> => {
    if (activeKeyRef.current !== workspaceKey) return null;
    if (!profile || readbackLock.current)
      throw new Error("Reload current Brand details before saving.");
    if (
      !completion?.exactRetry &&
      contextRevisionFloor.current.key === workspaceKey &&
      contextRevisionFloor.current.revision > profile.revision
    ) {
      const message =
        "Reload the current Brand profile before saving. Newer Brand context is already known.";
      setError(message);
      throw new Error(message);
    }
    setSaving(true);
    setError("");
    setConflicted(false);
    const attempt =
      completion?.attempt ??
      idempotencyKeysRef.current.begin(path, method, body, expectedRevision);
    try {
      const response = await requestRef.current<T>(
        path,
        mutationRequestOptions(method, attempt.command, attempt.key),
      );
      if (activeKeyRef.current !== workspaceKey) return null;
      if (!completion?.attempt)
        idempotencyKeysRef.current.complete(path, method, body, attempt.key);
      return response;
    } catch (caught) {
      // A definite refusal can be retired. A lost response must keep the
      // exact original command even when another form reloads the profile.
      if (
        !completion?.attempt &&
        caught &&
        typeof caught === "object" &&
        "status" in caught &&
        caught.status === 409 &&
        "code" in caught &&
        caught.code === "CONFLICT"
      )
        idempotencyKeysRef.current.complete(path, method, body, attempt.key);
      const draftIsCurrent =
        !completion ||
        isCompletionCurrent(
          completion.token,
          activeKeyRef.current,
          completion.currentInstance(),
        );
      if (activeKeyRef.current === workspaceKey && draftIsCurrent) {
        const message = completion?.safeError ?? errorMessage(caught);
        setError(message);
        if (/conflict|changed|stale/iu.test(message)) setConflicted(true);
      }
      throw caught;
    } finally {
      if (activeKeyRef.current === workspaceKey) setSaving(false);
    }
  };

  const acceptProfile = (incoming: BrandProfile) => {
    if (activeKeyRef.current !== workspaceKey) return false;
    const current =
      recordRef.current?.key === workspaceKey
        ? recordRef.current.profile
        : profile;
    if (current && incoming.revision < current.revision) {
      void load(workspaceKey);
      return false;
    }
    const next = { key: workspaceKey, profile: incoming };
    recordRef.current = next;
    setRecord(next);
    return true;
  };

  const mutate = async (
    path: string,
    method: string,
    body: Record<string, unknown>,
    completion?: { token: CompletionToken; currentInstance: () => number },
  ) => {
    if (!profile) return null;
    const response = await command<MutationResult>(
      path,
      method,
      body,
      profile.revision,
      completion,
    );
    if (response) acceptProfile(response.profile);
    return response;
  };

  const reloadForRebase = async () => {
    const loaded = await load();
    if (activeKeyRef.current === workspaceKey) setConflicted(false);
    return loaded;
  };

  return {
    profile,
    context,
    contextProfileMismatch:
      !loading &&
      contextRecord?.key === workspaceKey &&
      contextRecord.context.revision !== profile?.revision,
    contextLoading: contextRead.key === workspaceKey && contextRead.loading,
    contextError:
      contextRead.key === workspaceKey
        ? contextRead.error ||
          (!loading &&
          contextRecord?.key === workspaceKey &&
          contextRecord.context.revision !== profile?.revision
            ? "Brand context belongs to another profile revision. Reload it before using media or confirmation."
            : "")
        : "",
    reloadContext,
    currentProfile: () =>
      recordRef.current?.key === workspaceKey &&
      activeKeyRef.current === workspaceKey
        ? recordRef.current.profile
        : null,
    loading,
    error,
    saving: saving || readbackPending,
    commandSaving: saving,
    readbackPending,
    profileKnownStale:
      contextRevisionFloor.current.key === workspaceKey &&
      contextRevisionFloor.current.revision > (profile?.revision ?? -1),
    lockWritesForReadback,
    conflicted,
    load,
    reloadForRebase,
    command,
    acceptProfile,
    mutate,
  };
}

function ReloadBrandDraft({
  state,
}: {
  state: ReturnType<typeof useBrandProfile>;
}) {
  return (
    <div className="field-note">
      Newer Brand details are available. Reload them to continue with this
      draft.
      <Button
        disabled={state.loading || state.saving}
        onClick={() => void state.load()}
      >
        Reload profile and keep draft
      </Button>
    </div>
  );
}

function BrandContextStatus({
  state,
}: {
  state: ReturnType<typeof useBrandProfile>;
}) {
  return (
    <div className="field-note">
      {state.contextLoading && (
        <p role="status">Checking current Brand context…</p>
      )}
      {state.contextError && <p role="alert">{state.contextError}</p>}
      <Button
        disabled={state.contextLoading}
        onClick={() => void state.reloadContext()}
      >
        {state.contextError ? "Retry Brand context" : "Refresh Brand context"}
      </Button>
      {state.contextProfileMismatch && (
        <Button disabled={state.loading} onClick={() => void state.load()}>
          Reload current Brand profile
        </Button>
      )}
    </div>
  );
}

const decisionsPath = "/api/brand/:workspaceId/social-attestations";
type Review = { version: number; revision: number; platform: string | null };
export function SocialReview({
  profile,
  request,
}: {
  profile: BrandProfile;
  request: BrandRequest;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(change?: Record<string, unknown>) {
    setBusy(true);
    setMessage("");
    try {
      if (!change) {
        const current = await request<Review>(decisionsPath);
        if (current.revision !== profile.revision)
          throw new Error("Reload the current profile before reviewing.");
        setReview(current);
      } else {
        await request(decisionsPath, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...change, expectedVersion: review?.version }),
        });
        setReview(null);
        setMessage(
          change.action === "revoke"
            ? "Social permissions revoked."
            : "Social decisions saved.",
        );
      }
    } catch (error) {
      setReview(null);
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  const permissions = (id: string) => (
    <>
      <label>
        <input type="checkbox" name={`${id}.processing`} /> Allow external
        processing
      </label>
      <label>
        <input type="checkbox" name={`${id}.public`} /> Allow public output
      </label>
    </>
  );
  function confirm(data: FormData) {
    const grant = (id: string) => ({
      processing: data.has(`${id}.processing`) ? "allowed" : "denied",
      publicOutput: data.has(`${id}.public`) ? "allowed" : "denied",
    });
    const instant = (field: string) =>
      data.get(field) ? new Date(String(data.get(field))).toISOString() : null;
    const fact = (id: string) => ({
      ...grant(id),
      qualifiers: String(data.get(`${id}.qualifiers`))
        .split("\n")
        .map((v) => v.trim())
        .filter(Boolean),
      validFrom: instant(`${id}.from`),
      validUntil: instant(`${id}.until`),
    });
    if (!data.has("mode")) {
      setMessage("Choose at least one generation mode.");
      return;
    }
    void submit({
      action: "confirm",
      expectedRevision: profile.revision,
      platform: data.get("platform"),
      productId: data.get("product") || null,
      speakerId: data.get("speaker") || null,
      modes: data.getAll("mode"),
      identity: fact("identity"),
      business_summary: fact("business_summary"),
      rules: profile.rules.map((r) => ({
        id: r.id,
        mandatory: data.has(`${r.id}.mandatory`),
        ...grant(r.id),
      })),
    });
  }
  return (
    <section className="brand-group">
      {!review ? (
        <Button disabled={busy} onClick={() => void submit()}>
          Review social permissions
        </Button>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            confirm(new FormData(event.currentTarget));
          }}
        >
          <fieldset disabled={busy}>
            <legend>Social generation permissions</legend>
            <p>
              These choices replace prior approvals for the workspace. Unchecked
              permissions are denied. Both facts and each mandatory rule require
              both permissions for generation.
            </p>
            <label>
              Platform
              <select name="platform" defaultValue={review.platform ?? "x"}>
                <option value="x">X</option>
                <option value="linkedin">LinkedIn</option>
              </select>
            </label>
            <label>
              Product
              <select name="product">
                <option value="">Brand only</option>
                {profile.products
                  .filter((p) => !p.archivedAt)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Speaker ID (optional)
              <input name="speaker" maxLength={200} />
            </label>
            <label>
              <input name="mode" type="checkbox" value="brand_only" /> Brand
              facts only
            </label>
            <label>
              <input name="mode" type="checkbox" value="rag" /> With dataset
              examples
            </label>
            {(["identity", "business_summary"] as const).map((id) => (
              <fieldset key={id}>
                <legend>
                  {id === "identity" ? "Identity" : "Business summary"}
                </legend>
                <p>
                  {profile.fields[id === "identity" ? "name" : "whatYouDo"]
                    ?.value ?? "Missing field"}
                </p>
                <label>
                  Qualifiers (one per line)
                  <textarea name={`${id}.qualifiers`} />
                </label>
                <label>
                  Valid from (optional)
                  <input type="datetime-local" name={`${id}.from`} />
                </label>
                <label>
                  Valid until (optional)
                  <input type="datetime-local" name={`${id}.until`} />
                </label>
                {permissions(id)}
              </fieldset>
            ))}
            {profile.rules.length === 0 && (
              <p>No rules apply to this profile.</p>
            )}
            {profile.rules.map((r) => (
              <fieldset key={r.id}>
                <legend>
                  {r.kind === "do" ? "Do" : "Do not"} {r.text}
                </legend>
                <label>
                  <input
                    name={`${r.id}.mandatory`}
                    type="checkbox"
                    defaultChecked
                  />{" "}
                  Mandatory for social posts
                </label>
                {permissions(r.id)}
              </fieldset>
            ))}
            <Button type="submit">Confirm social decisions</Button>
            {review.version > 0 && (
              <Button
                type="button"
                onClick={() => void submit({ action: "revoke" })}
              >
                Revoke social permissions
              </Button>
            )}
            <Button type="button" onClick={() => setReview(null)}>
              Cancel review
            </Button>
          </fieldset>
        </form>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

export function BrandProfileClient(props: ClientProps) {
  const state = useBrandProfile(props);
  const [edit, setEdit] = useState("");
  const [draft, setDraft] = useState("");
  const [editRevision, setEditRevision] = useState<number | null>(null);
  const [offerRevision, setOfferRevision] = useState<number | null>(null);
  const [offerDraft, setOfferDraft] = useState<string | null>(null);
  const [dateDraft, setDateDraft] = useState<string | null>(null);
  const profile = state.profile;
  const workspaceKey = `${props.workspace.id ?? ""}:${props.workspace.generation}`;
  const activeWorkspaceKeyRef = useRef(workspaceKey);
  const workspaceScopeRef = useRef(workspaceKey);
  const editInstanceRef = useRef(0);
  const offerInstanceRef = useRef(0);
  const refreshInstanceRef = useRef(0);
  const selectionInstanceRef = useRef(0);
  const pronunciationUploadInstanceRef = useRef(0);
  const pronunciationUploadAbortRef = useRef<AbortController | null>(null);
  const [pronunciationUploadProgress, setPronunciationUploadProgress] =
    useState<BrandUploadProgress | null>(null);
  const [pronunciationUploadError, setPronunciationUploadError] = useState("");
  const pronunciationPendingRef = useRef<PendingPronunciationRecording | null>(
    null,
  );
  const pronunciationBusyRef = useRef(false);
  const [pronunciationReplacementConsent, setPronunciationReplacementConsent] =
    useState(false);
  const [pronunciationPending, setPronunciationPending] =
    useState<PendingPronunciationRecording | null>(null);
  const refreshAbortRef = useRef<AbortController | null>(null);
  const refreshActionRef = useRef(false);
  const pendingApplyRef = useRef<PendingRefreshApply | null>(null);
  const [pendingApply, setPendingApply] = useState<PendingRefreshApply | null>(
    null,
  );
  const retainApply = useCallback((pending: PendingRefreshApply | null) => {
    pendingApplyRef.current = pending;
    setPendingApply(pending);
  }, []);
  const pendingDismissRef = useRef<PendingRefreshDismiss | null>(null);
  const [pendingDismiss, setPendingDismiss] =
    useState<PendingRefreshDismiss | null>(null);
  const retainDismiss = useCallback((pending: PendingRefreshDismiss | null) => {
    pendingDismissRef.current = pending;
    setPendingDismiss(pending);
  }, []);
  const [refreshNeedsReadback, setRefreshNeedsReadback] = useState(false);
  const [refreshJobRecord, setRefreshJobRecord] = useState<{
    key: string;
    job: RefreshJobView;
  } | null>(null);
  const [selectedSuggestionRecord, setSelectedSuggestionRecord] = useState<{
    key: string;
    jobId: string;
    jobRevision: number;
    ids: string[];
  } | null>(null);
  const [refreshErrorRecord, setRefreshErrorRecord] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [refreshBusyKey, setRefreshBusyKey] = useState("");
  const [refreshPollingKey, setRefreshPollingKey] = useState("");
  const [refreshAdmissionNotice, setRefreshAdmissionNotice] =
    useState<RefreshAdmissionNotice>(null);
  const [refreshCountdownNow, setRefreshCountdownNow] = useState(Date.now());
  activeWorkspaceKeyRef.current = workspaceKey;

  const retryAt =
    refreshAdmissionNotice?.key === workspaceKey &&
    refreshAdmissionNotice.kind === "rate_limited"
      ? refreshAdmissionNotice.retryAt
      : null;
  const retrySeconds =
    retryAt === null ? 0 : remainingRetrySeconds(retryAt, refreshCountdownNow);
  const existingRefreshJobId =
    refreshAdmissionNotice?.key === workspaceKey &&
    refreshAdmissionNotice.kind === "active_job"
      ? refreshAdmissionNotice.existingJobId
      : null;

  useEffect(() => {
    if (retryAt === null || retryAt <= Date.now()) return;
    const timer = window.setInterval(() => {
      setRefreshCountdownNow(Date.now());
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [retryAt]);

  useEffect(() => {
    if (workspaceScopeRef.current !== workspaceKey) {
      workspaceScopeRef.current = workspaceKey;
      editInstanceRef.current += 1;
      offerInstanceRef.current += 1;
      refreshInstanceRef.current += 1;
      selectionInstanceRef.current += 1;
      pronunciationUploadInstanceRef.current += 1;
      refreshAbortRef.current?.abort();
      refreshAbortRef.current = null;
      pronunciationUploadAbortRef.current?.abort();
      pronunciationUploadAbortRef.current = null;
      setPronunciationUploadProgress(null);
      setPronunciationUploadError("");
      pronunciationPendingRef.current = null;
      pronunciationBusyRef.current = false;
      setPronunciationPending(null);
      setPronunciationReplacementConsent(false);
      setRefreshJobRecord(null);
      refreshActionRef.current = false;
      retainApply(null);
      retainDismiss(null);
      setRefreshNeedsReadback(false);
      setSelectedSuggestionRecord(null);
      setRefreshErrorRecord(null);
      setRefreshAdmissionNotice(null);
      setRefreshBusyKey("");
      setRefreshPollingKey("");
      setEdit("");
      setDraft("");
      setOfferDraft(null);
      setDateDraft(null);
      setOfferRevision(null);
      setEditRevision(null);
    }
    return () => {
      selectionInstanceRef.current += 1;
      refreshInstanceRef.current += 1;
      refreshAbortRef.current?.abort();
      refreshAbortRef.current = null;
      pronunciationUploadInstanceRef.current += 1;
      pronunciationUploadAbortRef.current?.abort();
      pronunciationUploadAbortRef.current = null;
    };
  }, [workspaceKey, retainApply, retainDismiss]);

  const refreshJob =
    refreshJobRecord?.key === workspaceKey ? refreshJobRecord.job : null;
  const selectedSuggestionIds =
    selectedSuggestionRecord?.key === workspaceKey &&
    selectedSuggestionRecord.jobId === refreshJob?.id &&
    selectedSuggestionRecord.jobRevision === refreshJob?.jobRevision
      ? refreshJob.suggestions
          .filter((suggestion) =>
            selectedSuggestionRecord.ids.includes(suggestion.id),
          )
          .map((suggestion) => suggestion.id)
      : [];
  const scopedPendingApply =
    pendingApply?.workspaceKey === workspaceKey ? pendingApply : null;
  const scopedPendingDismiss =
    pendingDismiss?.workspaceKey === workspaceKey ? pendingDismiss : null;
  const refreshSelectionAvailable =
    !!profile?.website?.value &&
    refreshJob?.status === "succeeded" &&
    !refreshNeedsReadback &&
    !scopedPendingDismiss &&
    !state.profileKnownStale &&
    !state.loading &&
    refreshJob.baseKnowledgeRevision === profile.revision;
  const refreshError =
    refreshErrorRecord?.key === workspaceKey ? refreshErrorRecord.message : "";
  const isRefreshBusy = refreshBusyKey === workspaceKey;
  const isRefreshPolling = refreshPollingKey === workspaceKey;

  const openEdit = (label: string) => {
    editInstanceRef.current += 1;
    setEdit(label);
    setEditRevision(profile?.revision ?? null);
    setDraft(
      label === "Website"
        ? (profile?.website?.value ?? "")
        : (profile?.fields[fieldKeys[label]]?.value ?? ""),
    );
  };
  const closeEdit = () => {
    editInstanceRef.current += 1;
    setEdit("");
    setEditRevision(null);
    setDraft("");
  };
  const saveField = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !profile ||
      editRevision !== profile.revision ||
      state.profileKnownStale ||
      state.saving
    )
      return;
    const key = fieldKeys[edit];
    const token: CompletionToken = {
      workspaceKey,
      instance: editInstanceRef.current,
    };
    const completion = {
      token,
      currentInstance: () => editInstanceRef.current,
    };
    try {
      let response: MutationResult | null;
      if (edit === "Website")
        response = await state.mutate(
          "/api/brand/:workspaceId/profile",
          "PATCH",
          { patch: { website: draft.trim() || null } },
          completion,
        );
      else if (key)
        response = await state.mutate(
          "/api/brand/:workspaceId/profile",
          "PATCH",
          { patch: { [key]: draft } },
          completion,
        );
      else if (edit === "Pronunciation")
        response = await state.mutate(
          "/api/brand/:workspaceId/pronunciation",
          "PUT",
          { text: draft },
          completion,
        );
      else return;
      if (
        !response ||
        !isCompletionCurrent(
          token,
          activeWorkspaceKeyRef.current,
          editInstanceRef.current,
        )
      )
        return;
      closeEdit();
      props.notify("Brand details saved.");
    } catch {}
  };

  const isRefreshCurrent = (token: CompletionToken) =>
    isCompletionCurrent(
      token,
      activeWorkspaceKeyRef.current,
      refreshInstanceRef.current,
    );

  const isSelectionCurrent = (token: CompletionToken) =>
    isCompletionCurrent(
      token,
      activeWorkspaceKeyRef.current,
      selectionInstanceRef.current,
    );

  const stopRefreshPolling = () => {
    refreshInstanceRef.current += 1;
    refreshAbortRef.current?.abort();
    refreshAbortRef.current = null;
    setRefreshPollingKey("");
    setRefreshBusyKey("");
  };

  const pollRefreshJob = async (
    jobId: string,
    token: CompletionToken,
    controller: AbortController,
  ) => {
    setRefreshPollingKey(workspaceKey);
    try {
      for (let attempt = 0; attempt < 25; attempt += 1) {
        if (!isRefreshCurrent(token) || controller.signal.aborted) return;
        const job = await props.request<RefreshJobView>(
          `/api/brand/:workspaceId/refresh/${jobId}`,
          { method: "GET", cache: "no-store", signal: controller.signal },
        );
        if (!isRefreshCurrent(token) || controller.signal.aborted) return;
        const parsed = verifiedRefreshJob(job, jobId);
        setRefreshJobRecord({ key: workspaceKey, job: parsed });
        if (parsed.status === "failed") {
          setRefreshErrorRecord({
            key: workspaceKey,
            message:
              parsed.errorCode === "provider_unavailable"
                ? "The extraction service is unavailable. No brand details were changed."
                : "Refresh failed. No brand details were changed.",
          });
          return;
        }
        if (
          parsed.status === "succeeded" ||
          parsed.status === "applied" ||
          parsed.status === "dismissed"
        ) {
          setRefreshErrorRecord(null);
          return;
        }
        if (attempt < 24) {
          const shouldContinue = await waitForRefreshPoll(
            controller.signal,
            1200,
          );
          if (!shouldContinue) return;
        }
      }
      if (isRefreshCurrent(token))
        setRefreshErrorRecord({
          key: workspaceKey,
          message: "Refresh is still running. Check its status again shortly.",
        });
    } catch (caught) {
      if (!controller.signal.aborted && isRefreshCurrent(token))
        setRefreshErrorRecord({
          key: workspaceKey,
          message: errorMessage(caught),
        });
    } finally {
      if (isRefreshCurrent(token)) setRefreshPollingKey("");
    }
  };

  const checkRefreshStatus = async () => {
    if (!refreshJob || refreshActionRef.current) return;
    setSelectedSuggestionRecord(null);
    refreshAbortRef.current?.abort();
    const instance = refreshInstanceRef.current + 1;
    refreshInstanceRef.current = instance;
    const token: CompletionToken = { workspaceKey, instance };
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    setRefreshErrorRecord(null);
    await pollRefreshJob(refreshJob.id, token, controller);
  };

  const startRefresh = async () => {
    if (
      state.profileKnownStale ||
      state.saving ||
      state.loading ||
      refreshActionRef.current ||
      pendingApplyRef.current ||
      pendingDismissRef.current ||
      refreshNeedsReadback ||
      !profile?.website?.value ||
      retrySeconds > 0 ||
      existingRefreshJobId
    )
      return;
    refreshActionRef.current = true;
    refreshAbortRef.current?.abort();
    const instance = refreshInstanceRef.current + 1;
    refreshInstanceRef.current = instance;
    const token: CompletionToken = { workspaceKey, instance };
    const completion = {
      token,
      currentInstance: () => refreshInstanceRef.current,
    };
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    setRefreshBusyKey(workspaceKey);
    setRefreshErrorRecord(null);
    setRefreshJobRecord(null);
    setSelectedSuggestionRecord(null);
    setRefreshAdmissionNotice(null);
    try {
      const queued = await state.command<RefreshQueued>(
        "/api/brand/:workspaceId/refresh",
        "POST",
        {},
        profile.revision,
        completion,
      );
      if (!queued || !isRefreshCurrent(token) || controller.signal.aborted)
        return;
      setRefreshJobRecord({
        key: workspaceKey,
        job: {
          id: queued.jobId,
          status: "queued",
          jobRevision: 0,
          baseKnowledgeRevision: profile.revision,
          suggestions: [],
          errorCode: null,
        },
      });
      props.notify("Website refresh queued.");
      refreshActionRef.current = false;
      await pollRefreshJob(queued.jobId, token, controller);
    } catch (caught) {
      if (isRefreshCurrent(token) && !controller.signal.aborted) {
        const admission = refreshAdmissionFailure(caught);
        if (admission?.kind === "active_job") {
          setRefreshAdmissionNotice({
            key: workspaceKey,
            kind: "active_job",
            existingJobId: admission.existingJobId,
          });
          setRefreshErrorRecord({
            key: workspaceKey,
            message: "A refresh is already active for this workspace.",
          });
        } else if (admission?.kind === "rate_limited") {
          const now = Date.now();
          setRefreshCountdownNow(now);
          const retryAt = now + admission.retryAfterSeconds * 1_000;
          setRefreshAdmissionNotice({
            key: workspaceKey,
            kind: "rate_limited",
            retryAt,
          });
          setRefreshErrorRecord({
            key: workspaceKey,
            message: "Refresh is temporarily limited for this workspace.",
          });
        } else {
          setRefreshErrorRecord({
            key: workspaceKey,
            message: errorMessage(caught),
          });
        }
      }
    } finally {
      if (isRefreshCurrent(token)) {
        refreshActionRef.current = false;
        setRefreshBusyKey("");
      }
    }
  };

  const openExistingRefresh = async () => {
    if (!existingRefreshJobId) return;
    refreshAbortRef.current?.abort();
    const instance = refreshInstanceRef.current + 1;
    refreshInstanceRef.current = instance;
    const token: CompletionToken = { workspaceKey, instance };
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    setRefreshBusyKey(workspaceKey);
    setRefreshErrorRecord(null);
    try {
      const job = await props.request<RefreshJobView>(
        `/api/brand/:workspaceId/refresh/${existingRefreshJobId}`,
        { method: "GET", cache: "no-store", signal: controller.signal },
      );
      if (!isRefreshCurrent(token) || controller.signal.aborted) return;
      const parsed = verifiedRefreshJob(job, existingRefreshJobId);
      setRefreshJobRecord({ key: workspaceKey, job: parsed });
      setRefreshAdmissionNotice(null);
      setSelectedSuggestionRecord(null);
      await pollRefreshJob(parsed.id, token, controller);
    } catch (caught) {
      if (!controller.signal.aborted && isRefreshCurrent(token))
        setRefreshErrorRecord({
          key: workspaceKey,
          message: errorMessage(caught),
        });
    } finally {
      if (isRefreshCurrent(token)) setRefreshBusyKey("");
    }
  };

  const toggleSuggestion = (id: string) => {
    if (
      !refreshSelectionAvailable ||
      pendingApplyRef.current ||
      refreshActionRef.current ||
      !refreshJob?.suggestions.some((suggestion) => suggestion.id === id)
    )
      return;
    selectionInstanceRef.current += 1;
    const current = new Set(selectedSuggestionIds);
    if (current.has(id)) current.delete(id);
    else if (current.size < 2) current.add(id);
    if (refreshJob)
      setSelectedSuggestionRecord({
        key: workspaceKey,
        jobId: refreshJob.id,
        jobRevision: refreshJob.jobRevision,
        ids: [...current],
      });
  };

  const reloadRefreshResult = async () => {
    if (!refreshJob || refreshActionRef.current) return;
    const jobId = refreshJob.id;
    stopRefreshPolling();
    const instance = ++refreshInstanceRef.current;
    const token: CompletionToken = { workspaceKey, instance };
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    refreshActionRef.current = true;
    setRefreshBusyKey(workspaceKey);
    setRefreshNeedsReadback(true);
    setRefreshErrorRecord(null);
    setSelectedSuggestionRecord(null);
    try {
      const loaded = await state.load();
      if (!isRefreshCurrent(token) || controller.signal.aborted) return;
      if (!loaded || state.currentProfile()?.revision !== loaded.revision)
        throw Error(
          "Current Brand profile could not be verified. Reload this result again.",
        );
      const acknowledged = pendingApplyRef.current;
      if (
        acknowledged?.workspaceKey === workspaceKey &&
        acknowledged.jobId === jobId &&
        acknowledged.outcome === "acknowledged"
      ) {
        if (
          loaded.revision <
          (acknowledged.acknowledgedRevision ?? Number.MAX_SAFE_INTEGER)
        )
          throw Error("Acknowledged revision is unavailable.");
        retainApply(null);
        state.lockWritesForReadback(false);
        setRefreshNeedsReadback(false);
        return;
      }
      const job = await props.request<RefreshJobView>(
        `/api/brand/:workspaceId/refresh/${jobId}`,
        { method: "GET", cache: "no-store", signal: controller.signal },
      );
      if (!isRefreshCurrent(token) || controller.signal.aborted) return;
      const parsed = verifiedRefreshJob(job, jobId);
      setRefreshJobRecord({ key: workspaceKey, job: parsed });
      setRefreshNeedsReadback(false);
      const pending = pendingApplyRef.current;
      if (
        pending?.workspaceKey === workspaceKey &&
        pending.jobId === jobId &&
        (pending.outcome === "conflict" ||
          job.status === "applied" ||
          job.status === "dismissed")
      )
        retainApply(null);
      const dismissal = pendingDismissRef.current;
      if (
        dismissal?.workspaceKey === workspaceKey &&
        dismissal.jobId === jobId &&
        (dismissal.outcome === "conflict" ||
          job.status === "applied" ||
          job.status === "dismissed")
      )
        retainDismiss(null);
    } catch {
      if (!controller.signal.aborted && isRefreshCurrent(token))
        setRefreshErrorRecord({
          key: workspaceKey,
          message:
            "Current refresh result could not be loaded. Retry readback before choosing suggestions.",
        });
    } finally {
      if (isRefreshCurrent(token)) {
        refreshActionRef.current = false;
        setRefreshBusyKey("");
      }
    }
  };

  const applySuggestions = async () => {
    if (
      !profile ||
      !refreshJob ||
      refreshActionRef.current ||
      pendingDismissRef.current
    )
      return;
    let pending = pendingApplyRef.current;
    if (
      pending &&
      (pending.workspaceKey !== workspaceKey ||
        pending.jobId !== refreshJob.id ||
        pending.outcome !== "uncertain")
    )
      return;
    if (!pending) {
      const current = state.currentProfile();
      if (
        !refreshSelectionAvailable ||
        current?.revision !== refreshJob.baseKnowledgeRevision ||
        !current.website?.value ||
        selectedSuggestionIds.length === 0
      )
        return;
      pending = {
        workspaceKey,
        jobId: refreshJob.id,
        jobRevision: refreshJob.jobRevision,
        selectedIds: [...selectedSuggestionIds],
        outcome: "pending",
        attempt: new BrandMutationKeys().begin(
          `/api/brand/:workspaceId/refresh/${refreshJob.id}`,
          "POST",
          {
            jobRevision: refreshJob.jobRevision,
            selectedSuggestionIds: [...selectedSuggestionIds],
          },
          current.revision,
        ),
      };
    }
    const retained = pending;
    retainApply({ ...retained, outcome: "pending" });
    refreshActionRef.current = true;
    stopRefreshPolling();
    const token: CompletionToken = {
      workspaceKey,
      instance: selectionInstanceRef.current,
    };
    setRefreshBusyKey(workspaceKey);
    setRefreshErrorRecord(null);
    try {
      const result = await state.command<RefreshApplyReceipt>(
        `/api/brand/:workspaceId/refresh/${retained.jobId}`,
        "POST",
        {
          jobRevision: retained.jobRevision,
          selectedSuggestionIds: retained.selectedIds,
        },
        Number(retained.attempt.command.expectedRevision),
        {
          token,
          currentInstance: () => selectionInstanceRef.current,
          attempt: retained.attempt,
          exactRetry: retained.outcome === "uncertain",
          safeError:
            "Website suggestion apply was not confirmed. Reload the current refresh result to check its state.",
        },
      );
      if (!result || !isSelectionCurrent(token)) return;
      const revision = result.profile?.revision ?? result.revision;
      const receiptIds =
        result.result &&
        typeof result.result === "object" &&
        "selectedSuggestionIds" in result.result
          ? result.result.selectedSuggestionIds
          : null;
      if (
        !Number.isSafeInteger(revision) ||
        Number(revision) < 1 ||
        (!result.profile &&
          (result.replayed !== true ||
            JSON.stringify(receiptIds) !==
              JSON.stringify(retained.selectedIds)))
      )
        throw Error("Apply receipt could not be verified.");
      const acknowledged = {
        ...retained,
        outcome: "acknowledged" as const,
        acknowledgedRevision: Number(revision),
      };
      retainApply(acknowledged);
      setRefreshJobRecord({
        key: workspaceKey,
        job: { ...refreshJob, status: "applied" },
      });
      setSelectedSuggestionRecord(null);
      if (result.profile) {
        state.acceptProfile(result.profile);
        retainApply(null);
        props.notify("Selected website suggestions applied.");
      } else {
        state.lockWritesForReadback(true);
        const loaded = await state.load();
        if (!isSelectionCurrent(token)) return;
        if (!loaded || loaded.revision < Number(revision))
          throw Error("Acknowledged profile readback is unavailable.");
        retainApply(null);
        state.lockWritesForReadback(false);
        props.notify("Selected website suggestions applied.");
      }
    } catch (caught) {
      if (isSelectionCurrent(token)) {
        if (pendingApplyRef.current?.outcome === "acknowledged") {
          setRefreshNeedsReadback(true);
          setRefreshErrorRecord({
            key: workspaceKey,
            message:
              "The apply is acknowledged. Reload the current refresh result to recover current Brand details; do not submit it again.",
          });
          return;
        }
        const status =
          caught && typeof caught === "object" && "status" in caught
            ? Number(caught.status)
            : null;
        if (status !== null && status >= 400 && status < 500)
          setRefreshNeedsReadback(true);
        retainApply({
          ...retained,
          outcome:
            status !== null && status >= 400 && status < 500
              ? "conflict"
              : "uncertain",
        });
        setRefreshErrorRecord({
          key: workspaceKey,
          message:
            status === 409
              ? "The refresh result or Brand profile changed. Reload the current refresh result before selecting suggestions again."
              : "The apply outcome is not confirmed. Reload the current result or retry the exact original apply.",
        });
      }
    } finally {
      if (isSelectionCurrent(token)) {
        refreshActionRef.current = false;
        setRefreshBusyKey("");
      }
    }
  };

  const dismissRefresh = async () => {
    if (
      !profile ||
      !refreshJob ||
      pendingApplyRef.current ||
      refreshActionRef.current
    )
      return;
    const prior = pendingDismissRef.current;
    if (
      prior &&
      (prior.workspaceKey !== workspaceKey ||
        prior.jobId !== refreshJob.id ||
        prior.outcome !== "uncertain")
    )
      return;
    if (
      !prior &&
      (refreshNeedsReadback || state.profileKnownStale || state.loading)
    )
      return;
    const retained: PendingRefreshDismiss = prior ?? {
      workspaceKey,
      jobId: refreshJob.id,
      jobRevision: refreshJob.jobRevision,
      outcome: "pending",
      attempt: new BrandMutationKeys().begin(
        `/api/brand/:workspaceId/refresh/${refreshJob.id}`,
        "DELETE",
        { jobRevision: refreshJob.jobRevision },
        profile.revision,
      ),
    };
    retainDismiss({ ...retained, outcome: "pending" });
    refreshActionRef.current = true;
    stopRefreshPolling();
    const token: CompletionToken = {
      workspaceKey,
      instance: ++refreshInstanceRef.current,
    };
    setRefreshBusyKey(workspaceKey);
    setRefreshErrorRecord(null);
    try {
      const result = await state.command<{
        jobId: string;
        status: "dismissed";
        jobRevision: number;
      }>(
        `/api/brand/:workspaceId/refresh/${retained.jobId}`,
        "DELETE",
        { jobRevision: retained.jobRevision },
        Number(retained.attempt.command.expectedRevision),
        {
          token,
          currentInstance: () => refreshInstanceRef.current,
          attempt: retained.attempt,
          exactRetry: prior?.outcome === "uncertain",
          safeError:
            "The dismiss outcome is not confirmed. Read the current refresh result before starting another command.",
        },
      );
      if (!result || !isRefreshCurrent(token)) return;
      if (
        result.jobId !== retained.jobId ||
        result.status !== "dismissed" ||
        !Number.isSafeInteger(result.jobRevision) ||
        result.jobRevision < retained.jobRevision
      )
        throw Error("Dismiss receipt could not be verified.");
      retainDismiss(null);
      setRefreshNeedsReadback(false);
      setRefreshJobRecord({
        key: workspaceKey,
        job: {
          ...refreshJob,
          status: "dismissed",
          jobRevision: result.jobRevision,
        },
      });
      setSelectedSuggestionRecord(null);
      props.notify("Refresh result dismissed.");
    } catch (caught) {
      if (isRefreshCurrent(token)) {
        const status =
          caught && typeof caught === "object" && "status" in caught
            ? Number(caught.status)
            : null;
        retainDismiss({
          ...retained,
          outcome:
            status !== null && status >= 400 && status < 500
              ? "conflict"
              : "uncertain",
        });
        setRefreshNeedsReadback(true);
        setRefreshErrorRecord({
          key: workspaceKey,
          message:
            status === 409
              ? "Brand knowledge or the refresh result changed. Reload the current refresh result before dismissing again."
              : "The dismiss outcome is not confirmed. Reload status or retry the exact original dismiss.",
        });
      }
    } finally {
      if (isRefreshCurrent(token)) {
        refreshActionRef.current = false;
        setRefreshBusyKey("");
      }
    }
  };

  const savePronunciationAudio = async (
    file: File,
    retry?: PendingPronunciationRecording,
  ) => {
    const port = props.mediaUploadPort;
    const workspaceId = props.workspace.id;
    if (
      !port ||
      !workspaceId ||
      !profile ||
      pronunciationBusyRef.current ||
      props.workspace.status !== "ready" ||
      activeWorkspaceKeyRef.current !== workspaceKey
    )
      return;
    if (
      retry &&
      (pronunciationPendingRef.current !== retry ||
        retry.workspaceKey !== workspaceKey ||
        retry.text !== pronunciationText ||
        retry.rejected ||
        retry.denied)
    )
      return;
    if (!pronunciationText.trim()) {
      setPronunciationUploadError(
        "Save pronunciation text before attaching a recording.",
      );
      return;
    }
    const pending: PendingPronunciationRecording = retry ?? {
      workspaceKey,
      file,
      text: pronunciationText,
      asset: null,
      attempt: null,
    };
    pronunciationPendingRef.current = pending;
    setPronunciationPending(pending);
    setPronunciationReplacementConsent(false);
    pronunciationBusyRef.current = true;
    pronunciationUploadAbortRef.current?.abort();
    const controller = new AbortController();
    pronunciationUploadAbortRef.current = controller;
    const instance = pronunciationUploadInstanceRef.current + 1;
    pronunciationUploadInstanceRef.current = instance;
    const token: CompletionToken = { workspaceKey, instance };
    const isCurrent = () =>
      isCompletionCurrent(
        token,
        activeWorkspaceKeyRef.current,
        pronunciationUploadInstanceRef.current,
      ) && pronunciationPendingRef.current === pending;
    setPronunciationUploadError("");
    setPronunciationUploadProgress({
      phase: "uploading",
      completedFiles: 0,
      totalFiles: 1,
    });
    let attaching = false;
    try {
      let audioAsset = pending.asset;
      if (!audioAsset) {
        const assets = await port.uploadFiles({
          workspaceId,
          generation: props.workspace.generation,
          purpose: "pronunciation",
          files: [pending.file],
          signal: controller.signal,
          onProgress: (progress) => {
            if (isCurrent()) setPronunciationUploadProgress(progress);
          },
        });
        if (!isCurrent() || controller.signal.aborted) return;
        if (!validReadyUploads(assets, 1) || !assets[0])
          throw new Error(
            "Creative did not return one ready pronunciation recording.",
          );
        audioAsset = assets[0];
        pending.asset = audioAsset;
      }
      const path = "/api/brand/:workspaceId/pronunciation";
      const body = {
        text: pending.text,
        audio: {
          assetId: audioAsset.assetId,
          expectedAssetVersion: audioAsset.version,
        },
      };
      // Rebase clears other form intents. This uncertain attachment retains its
      // original key and revision until its exact command has resolved.
      pending.attempt ??= new BrandMutationKeys().begin(
        path,
        "PUT",
        body,
        profile.revision,
      );
      attaching = true;
      const result = await state.command<MutationResult>(
        path,
        "PUT",
        body,
        profile.revision,
        {
          token,
          currentInstance: () => pronunciationUploadInstanceRef.current,
          attempt: pending.attempt,
        },
      );
      if (!result || !isCurrent()) return;
      setPronunciationUploadProgress(null);
      pronunciationBusyRef.current = false;
      pronunciationPendingRef.current = null;
      setPronunciationPending(null);
      const accepted = state.acceptProfile(result.profile);
      if (accepted) void state.load();
      if (
        accepted &&
        result.profile.pronunciation.text?.value === pending.text &&
        result.profile.pronunciation.audio?.assetId === audioAsset.assetId &&
        result.profile.pronunciation.audio.version === audioAsset.version
      ) {
        props.notify("Pronunciation recording attached.");
      } else {
        setPronunciationUploadError(
          "Recording retry resolved. Review the current pronunciation before choosing a recording.",
        );
      }
    } catch (caught) {
      if (!controller.signal.aborted && isCurrent()) {
        if (
          attaching &&
          caught &&
          typeof caught === "object" &&
          "status" in caught
        ) {
          if (
            caught.status === 409 &&
            "code" in caught &&
            caught.code === "CONFLICT"
          ) {
            pending.rejected = true;
            pending.reviewedRevision = undefined;
          }
          if (caught.status === 401 || caught.status === 403)
            pending.denied = true;
        }
        setPronunciationUploadProgress(null);
        setPronunciationUploadError(errorMessage(caught));
      }
    } finally {
      if (pronunciationPendingRef.current === pending)
        pronunciationBusyRef.current = false;
    }
  };

  const reloadRecordingVersion = async () => {
    const retained = pronunciationPendingRef.current;
    const capturedKey = workspaceKey;
    const instance = pronunciationUploadInstanceRef.current;
    setPronunciationReplacementConsent(false);
    if (retained?.rejected) {
      retained.reviewedRevision = undefined;
      setPronunciationPending({ ...retained });
    }
    const loaded = await state.reloadForRebase();
    if (
      loaded &&
      loaded.workspaceId === props.workspace.id &&
      retained?.rejected &&
      !retained.denied &&
      pronunciationPendingRef.current === retained &&
      activeWorkspaceKeyRef.current === capturedKey &&
      pronunciationUploadInstanceRef.current === instance
    ) {
      retained.reviewedRevision = loaded.revision;
      setPronunciationPending({ ...retained });
    }
  };
  const attachReviewedRecording = () => {
    const retained = pronunciationPendingRef.current;
    if (
      !retained?.rejected ||
      retained.denied ||
      !retained.asset ||
      !pronunciationReplacementConsent ||
      !profile ||
      state.loading ||
      state.saving ||
      pronunciationBusyRef.current ||
      props.workspace.status !== "ready" ||
      activeWorkspaceKeyRef.current !== workspaceKey ||
      retained.workspaceKey !== workspaceKey ||
      retained.text !== pronunciationText ||
      retained.reviewedRevision !== profile.revision
    )
      return;
    const next: PendingPronunciationRecording = {
      workspaceKey,
      file: retained.file,
      text: retained.text,
      asset: retained.asset,
      attempt: null,
    };
    pronunciationPendingRef.current = next;
    setPronunciationPending(next);
    void savePronunciationAudio(next.file, next);
  };

  const clearPronunciationAudio = async () => {
    if (!profile) return;
    pronunciationPendingRef.current = null;
    pronunciationBusyRef.current = false;
    setPronunciationPending(null);
    setPronunciationUploadError("");
    setPronunciationUploadProgress(null);
    pronunciationUploadAbortRef.current?.abort();
    pronunciationUploadInstanceRef.current += 1;
    const token: CompletionToken = {
      workspaceKey,
      instance: pronunciationUploadInstanceRef.current,
    };
    try {
      const result = await state.mutate(
        "/api/brand/:workspaceId/pronunciation",
        "PUT",
        { text: pronunciationText, audio: null },
        {
          token,
          currentInstance: () => pronunciationUploadInstanceRef.current,
        },
      );
      if (
        !result ||
        !isCompletionCurrent(
          token,
          activeWorkspaceKeyRef.current,
          pronunciationUploadInstanceRef.current,
        )
      )
        return;
      void state.load();
      props.notify("Pronunciation recording removed.");
    } catch (caught) {
      if (
        isCompletionCurrent(
          token,
          activeWorkspaceKeyRef.current,
          pronunciationUploadInstanceRef.current,
        )
      )
        setPronunciationUploadError(errorMessage(caught));
    }
  };

  if (props.workspace.status === "loading" || (state.loading && !profile))
    return <p role="status">Loading your brand profile…</p>;
  if (props.workspace.status === "signed_out")
    return <p role="status">Sign in to view a workspace brand profile.</p>;
  if (props.workspace.status === "error")
    return <p role="alert">Workspace access is unavailable.</p>;
  if (state.error && !profile)
    return (
      <section role="alert">
        <p>{state.error}</p>
        <Button onClick={() => void state.load()}>Try again</Button>
      </section>
    );
  if (!profile)
    return <p role="status">Choose a workspace to view its brand profile.</p>;

  const offerText = offerDraft ?? profile.promotion?.text ?? "";
  const offerDate = dateDraft ?? profile.promotion?.lastDay ?? "";
  const pronunciationText = profile.pronunciation.text?.value ?? "";
  const currentContext =
    state.context?.revision === profile.revision ? state.context : null;
  const pronunciationConfirmed = currentContext
    ? currentContext.pronunciation.confirmed
    : !state.profileKnownStale &&
      !profile.pronunciation.audio &&
      Boolean(profile.pronunciation.confirmedAt);
  const offerExpired =
    !!profile.promotion && !!currentContext && !currentContext.promotion;
  const timezoneLabel = currentContext
    ? currentContext.timezoneSource === "utc-fallback"
      ? `${currentContext.timezone} fallback`
      : currentContext.timezone
    : "workspace timezone unavailable";
  return (
    <>
      <p className="brand-intro">
        Guido reads these saved details before making anything. Empty fields are
        not used as facts.
      </p>
      <BrandContextStatus state={state} />
      {process.env.NODE_ENV === "development" && (
        <PdfReview
          key={workspaceKey}
          profile={profile}
          request={props.request}
          disabled={state.saving || state.loading || state.profileKnownStale}
          mutate={state.mutate}
        />
      )}
      <SocialReview
        key={`${workspaceKey}:${profile.revision}`}
        profile={profile}
        request={props.request}
      />
      {state.error && (
        <div role="alert" className="field-note">
          {state.error}
          {state.conflicted && (
            <>
              {" "}
              <Button onClick={() => void reloadRecordingVersion()}>
                Reload current version
              </Button>
            </>
          )}
        </div>
      )}
      {brandFields.map((group) => (
        <section className="brand-group" key={group.title}>
          <h2 className="label">{group.title}</h2>
          <div className="surface field-list">
            {group.title === "Proof" && (
              <p className="field-note">
                Add only real words and numbers you can stand behind. Empty
                fields stay empty.
              </p>
            )}
            {group.fields.map(([label]) => {
              const value = profile.fields[fieldKeys[label]]?.value ?? "";
              return (
                <button
                  className="brand-field"
                  type="button"
                  key={label}
                  onClick={() => openEdit(label)}
                >
                  <span>{label}</span>
                  <span>
                    {value || (
                      <span className="muted">Add {label.toLowerCase()}</span>
                    )}
                  </span>
                  <Icon name="down" size={15} />
                </button>
              );
            })}
          </div>
        </section>
      ))}
      <IndustryProfileEditor
        workspaceId={profile.workspaceId}
        niche={profile.fields.niche?.value ?? ""}
      />
      <section className="brand-group">
        <h2 className="label">Tone and voice</h2>
        <div className="surface">
          <p className="field-note">Saved rules guide future copy.</p>
          <Rules
            kind="do"
            profile={profile}
            mutate={state.mutate}
            saving={state.saving}
            workspaceKey={workspaceKey}
          />
          <Rules
            kind="dont"
            profile={profile}
            mutate={state.mutate}
            saving={state.saving}
            workspaceKey={workspaceKey}
          />
        </div>
      </section>
      <section className="surface section-space">
        <h2>Current promotion</h2>
        <p>
          Guido uses your exact wording for eligible new content. Existing
          content is unchanged.
        </p>
        <p>
          {profile.promotion ? (
            <>
              <strong>{profile.promotion.text}</strong>
              <br />
              {currentContext
                ? offerExpired
                  ? "Expired"
                  : "Active"
                : "Status unavailable until workspace context loads"}
              {profile.promotion.lastDay
                ? ` through ${profile.promotion.lastDay} inclusive (${timezoneLabel})`
                : " · no end date"}
            </>
          ) : (
            "No promotion saved."
          )}
        </p>
        <label>
          Your current offer
          <input
            value={offerText}
            onChange={(event) => {
              offerInstanceRef.current += 1;
              if (offerRevision === null) {
                setOfferRevision(profile.revision);
                setDateDraft(offerDate);
              }
              setOfferDraft(event.target.value);
            }}
          />
        </label>
        <label>
          Last day, optional
          <input
            type="date"
            value={offerDate}
            onChange={(event) => {
              offerInstanceRef.current += 1;
              if (offerRevision === null) {
                setOfferRevision(profile.revision);
                setOfferDraft(offerText);
              }
              setDateDraft(event.target.value);
            }}
          />
        </label>
        {offerRevision !== null && offerRevision !== profile.revision && (
          <div role="alert">
            <p>
              The saved promotion changed. Your offer draft is kept. Current
              saved offer: {profile.promotion?.text ?? "No offer"}{" "}
              {profile.promotion?.lastDay ?? ""}
            </p>
            <Button
              disabled={
                state.loading || state.profileKnownStale || state.saving
              }
              onClick={() => setOfferRevision(profile.revision)}
            >
              Apply my offer to the reviewed version
            </Button>
          </div>
        )}
        <div className="inline">
          <Button
            className="dark"
            disabled={
              state.saving ||
              state.loading ||
              state.profileKnownStale ||
              (offerRevision !== null && offerRevision !== profile.revision) ||
              !offerText.trim()
            }
            onClick={async () => {
              if (
                state.loading ||
                state.saving ||
                state.profileKnownStale ||
                (offerRevision !== null && offerRevision !== profile.revision)
              )
                return;
              const token: CompletionToken = {
                workspaceKey,
                instance: offerInstanceRef.current,
              };
              try {
                const response = await state.mutate(
                  "/api/brand/:workspaceId/promotion",
                  "PUT",
                  { text: offerText, lastDay: offerDate || null },
                  {
                    token,
                    currentInstance: () => offerInstanceRef.current,
                  },
                );
                if (
                  !response ||
                  !isCompletionCurrent(
                    token,
                    activeWorkspaceKeyRef.current,
                    offerInstanceRef.current,
                  )
                )
                  return;
                setOfferDraft(null);
                setDateDraft(null);
                setOfferRevision(null);
                void state.load();
                props.notify("Promotion saved.");
              } catch {}
            }}
          >
            Save offer
          </Button>
          <Button
            disabled={
              state.saving ||
              state.loading ||
              state.profileKnownStale ||
              (offerRevision !== null && offerRevision !== profile.revision) ||
              !profile.promotion
            }
            onClick={async () => {
              const token: CompletionToken = {
                workspaceKey,
                instance: offerInstanceRef.current,
              };
              try {
                const response = await state.mutate(
                  "/api/brand/:workspaceId/promotion",
                  "DELETE",
                  {},
                  {
                    token,
                    currentInstance: () => offerInstanceRef.current,
                  },
                );
                if (
                  !response ||
                  !isCompletionCurrent(
                    token,
                    activeWorkspaceKeyRef.current,
                    offerInstanceRef.current,
                  )
                )
                  return;
                setOfferDraft(null);
                setDateDraft(null);
                setOfferRevision(null);
                void state.load();
                props.notify("Promotion cleared.");
              } catch {}
            }}
          >
            No offer
          </Button>
        </div>
      </section>
      <section className="surface section-space">
        <h2>How Guido says your names</h2>
        <p>
          Write the pronunciation you want used. There is no suggestion until
          you provide one.
        </p>
        <InfoRow
          title={profile.fields.name?.value || "Brand name not set"}
          description={pronunciationText || "No pronunciation saved."}
        >
          <Button
            disabled={
              state.saving ||
              !pronunciationText ||
              pronunciationConfirmed ||
              (!!profile.pronunciation.audio && !currentContext)
            }
            onClick={async () => {
              const submittedWorkspaceKey = workspaceKey;
              try {
                const response = await state.mutate(
                  "/api/brand/:workspaceId/pronunciation",
                  "POST",
                  { action: "confirm" },
                );
                if (
                  !response ||
                  activeWorkspaceKeyRef.current !== submittedWorkspaceKey
                )
                  return;
                void state.load();
                props.notify("Pronunciation confirmed.");
              } catch {}
            }}
          >
            Yes, that’s right
          </Button>
          <Button
            onClick={() => {
              setEdit("Pronunciation");
              setEditRevision(profile.revision);
              setDraft(pronunciationText);
            }}
          >
            Edit
          </Button>
          {pronunciationConfirmed && (
            <small>Confirmed for the currently available text and audio.</small>
          )}
        </InfoRow>
        {profile.pronunciation.audio && (
          <div className="inline">
            <span className="field-note">
              A pronunciation recording is attached to this text.
            </span>
            {props.mediaUploadPort ? (
              <Button
                disabled={state.saving}
                onClick={() => void clearPronunciationAudio()}
              >
                Remove recording
              </Button>
            ) : (
              <span className="field-note">
                Removal controls will appear when Creative’s workspace upload
                port is connected.
              </span>
            )}
          </div>
        )}
        {props.mediaUploadPort ? (
          <label className="button">
            Choose audio recording
            <input
              type="file"
              accept="audio/*"
              hidden
              disabled={
                !pronunciationText ||
                state.saving ||
                !!pronunciationUploadProgress
              }
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void savePronunciationAudio(file);
              }}
            />
          </label>
        ) : (
          <p className="field-note">
            Recording controls will appear when Creative’s workspace upload port
            is connected.
          </p>
        )}
        {pronunciationUploadProgress && (
          <p role="status">
            {pronunciationUploadProgress.phase === "uploading"
              ? `Uploading recording (${pronunciationUploadProgress.completedFiles}/${pronunciationUploadProgress.totalFiles})…`
              : "Checking recording readiness…"}
          </p>
        )}
        {pronunciationUploadError && (
          <p role="alert">{pronunciationUploadError}</p>
        )}
        {pronunciationPending?.workspaceKey === workspaceKey &&
          pronunciationUploadError && (
            <div className="field-note">
              <p>
                {pronunciationPending.asset
                  ? "The verified recording is retained for this attachment retry."
                  : "The selected recording is retained for retry."}
              </p>
              {pronunciationPending.text !== pronunciationText && (
                <p>
                  Pronunciation text changed. Choose a recording for the current
                  text.
                </p>
              )}
              {pronunciationPending.denied ? (
                <p>
                  Workspace permission no longer permits this attachment. The
                  recording was not confirmed. Restore access before choosing
                  another attachment.
                </p>
              ) : pronunciationPending.rejected ? (
                <>
                  <p>
                    The recording attachment was rejected because Brand changed.
                    Reload and review the current version before replacing its
                    recording.
                  </p>
                  <Button
                    disabled={state.loading || state.saving}
                    onClick={() => void reloadRecordingVersion()}
                  >
                    Reload recording attachment version
                  </Button>
                  {pronunciationPending.reviewedRevision ===
                    profile.revision && (
                    <p>
                      Reviewed Brand revision {profile.revision}. Attaching the
                      retained recording will replace any recording on this
                      version.
                    </p>
                  )}
                  <label>
                    <input
                      type="checkbox"
                      checked={pronunciationReplacementConsent}
                      disabled={
                        state.loading ||
                        state.saving ||
                        pronunciationPending.reviewedRevision !==
                          profile.revision ||
                        pronunciationPending.text !== pronunciationText
                      }
                      onChange={(event) =>
                        setPronunciationReplacementConsent(event.target.checked)
                      }
                    />
                    Replace the recording on this reviewed Brand version
                  </label>
                  <Button
                    disabled={
                      state.loading ||
                      state.saving ||
                      !!pronunciationUploadProgress ||
                      pronunciationPending.reviewedRevision !==
                        profile.revision ||
                      pronunciationPending.text !== pronunciationText ||
                      !pronunciationReplacementConsent
                    }
                    onClick={attachReviewedRecording}
                  >
                    Attach retained recording to reviewed version
                  </Button>
                </>
              ) : (
                <Button
                  disabled={
                    state.saving ||
                    !!pronunciationUploadProgress ||
                    pronunciationPending.text !== pronunciationText
                  }
                  onClick={() =>
                    void savePronunciationAudio(
                      pronunciationPending.file,
                      pronunciationPending,
                    )
                  }
                >
                  {pronunciationPending.asset
                    ? "Retry recording attachment"
                    : "Retry recording upload"}
                </Button>
              )}
            </div>
          )}
      </section>
      <section className="surface section-space">
        <h2>Website</h2>
        <InfoRow
          title={profile.website?.value || "No website saved"}
          description="Save an HTTP or HTTPS website address, then review any sourced suggestions before they change your profile."
        >
          <Button onClick={() => openEdit("Website")}>Edit website</Button>
          <Button
            disabled={
              !profile.website?.value ||
              state.profileKnownStale ||
              state.loading ||
              !!scopedPendingApply ||
              !!scopedPendingDismiss ||
              refreshNeedsReadback ||
              state.saving ||
              isRefreshBusy ||
              isRefreshPolling ||
              retrySeconds > 0 ||
              !!existingRefreshJobId ||
              refreshJob?.status === "queued" ||
              refreshJob?.status === "running"
            }
            onClick={() => void startRefresh()}
          >
            {retrySeconds > 0
              ? `Refresh available in ${retrySeconds}s`
              : isRefreshBusy
                ? "Starting refresh…"
                : "Refresh brand profile"}
          </Button>
        </InfoRow>
        {!profile.website?.value && (
          <p className="field-note">
            Save a website before refreshing the profile.
          </p>
        )}
        {refreshError && (
          <p role="alert" className="field-note">
            {refreshError}
          </p>
        )}
        {existingRefreshJobId && (
          <div className="inline">
            <Button
              disabled={state.saving || isRefreshBusy || isRefreshPolling}
              onClick={() => void openExistingRefresh()}
            >
              {isRefreshBusy ? "Opening refresh…" : "Open existing refresh"}
            </Button>
          </div>
        )}
        {retrySeconds > 0 && (
          <p role="status" className="field-note">
            You can request another refresh in {retrySeconds} seconds.
          </p>
        )}
        {refreshJob && (
          <section className="field-list" aria-label="Website refresh status">
            <div className="split-heading">
              <h3>Website refresh</h3>
              <small>{refreshJob.status}</small>
            </div>
            <p role="status">{refreshStatusText(refreshJob.status)}</p>
            {(refreshJob.status === "queued" ||
              refreshJob.status === "running") && (
              <div className="inline">
                {isRefreshPolling ? (
                  <Button onClick={stopRefreshPolling}>Stop checking</Button>
                ) : (
                  <Button onClick={() => void checkRefreshStatus()}>
                    Check status
                  </Button>
                )}
              </div>
            )}
            <Button
              disabled={
                state.commandSaving || isRefreshBusy || isRefreshPolling
              }
              onClick={() => void reloadRefreshResult()}
            >
              Reload current refresh result
            </Button>
            {refreshJob.status === "succeeded" &&
              !refreshSelectionAvailable && (
                <p role="status">
                  {refreshNeedsReadback
                    ? "Reload the current refresh result before selecting suggestions."
                    : "Brand knowledge or the saved website changed since these suggestions were prepared. Request a new refresh before selecting suggestions."}
                </p>
              )}
            {scopedPendingApply?.outcome === "uncertain" && (
              <p role="status">
                The original apply outcome is still unconfirmed. Its exact
                selection and request are retained; readback does not start
                another refresh.
              </p>
            )}
            {refreshJob.status === "succeeded" &&
              (refreshJob.suggestions.length ? (
                <>
                  <p>
                    Choose up to two suggestions to add to your saved profile.
                  </p>
                  {refreshJob.suggestions.map((suggestion) => {
                    const checked = (
                      scopedPendingApply?.jobId === refreshJob.id &&
                      scopedPendingApply.jobRevision === refreshJob.jobRevision
                        ? scopedPendingApply.selectedIds
                        : selectedSuggestionIds
                    ).includes(suggestion.id);
                    return (
                      <label className="surface" key={suggestion.id}>
                        <span className="inline">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={
                              state.saving ||
                              isRefreshBusy ||
                              isRefreshPolling ||
                              !!scopedPendingApply ||
                              !refreshSelectionAvailable ||
                              (!checked && selectedSuggestionIds.length >= 2)
                            }
                            onChange={() => toggleSuggestion(suggestion.id)}
                          />
                          <strong>
                            {suggestion.field === "name"
                              ? "Brand name"
                              : "What you do"}
                          </strong>
                        </span>
                        <span>{suggestion.value}</span>
                        <small>
                          Source:{" "}
                          <a
                            href={suggestion.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {suggestion.sourceUrl}
                          </a>
                          {` · Retrieved ${new Date(suggestion.retrievedAt).toLocaleString()}`}
                        </small>
                      </label>
                    );
                  })}
                  <div className="inline">
                    <Button
                      className="dark"
                      disabled={
                        state.saving ||
                        isRefreshBusy ||
                        isRefreshPolling ||
                        scopedPendingApply?.outcome === "conflict" ||
                        scopedPendingApply?.outcome === "acknowledged" ||
                        (scopedPendingApply?.outcome !== "uncertain" &&
                          (!refreshSelectionAvailable ||
                            selectedSuggestionIds.length === 0))
                      }
                      onClick={() => void applySuggestions()}
                    >
                      {isRefreshBusy
                        ? "Applying…"
                        : scopedPendingApply?.outcome === "uncertain"
                          ? "Retry exact apply"
                          : "Apply selected"}
                    </Button>
                    <Button
                      disabled={
                        state.saving ||
                        isRefreshBusy ||
                        isRefreshPolling ||
                        (refreshNeedsReadback &&
                          scopedPendingDismiss?.outcome !== "uncertain") ||
                        scopedPendingDismiss?.outcome === "conflict" ||
                        !!scopedPendingApply
                      }
                      onClick={() => void dismissRefresh()}
                    >
                      {scopedPendingDismiss?.outcome === "uncertain"
                        ? "Retry exact dismiss"
                        : "Dismiss"}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p>
                    No sourced suggestions were returned. No details were
                    changed.
                  </p>
                  <Button
                    disabled={
                      state.saving ||
                      isRefreshBusy ||
                      (refreshNeedsReadback &&
                        scopedPendingDismiss?.outcome !== "uncertain") ||
                      scopedPendingDismiss?.outcome === "conflict" ||
                      !!scopedPendingApply
                    }
                    onClick={() => void dismissRefresh()}
                  >
                    {scopedPendingDismiss?.outcome === "uncertain"
                      ? "Retry exact dismiss"
                      : "Dismiss"}
                  </Button>
                </>
              ))}
            {refreshJob.status === "failed" && (
              <Button
                disabled={
                  state.saving ||
                  state.loading ||
                  state.profileKnownStale ||
                  isRefreshBusy ||
                  retrySeconds > 0
                }
                onClick={() => void startRefresh()}
              >
                {retrySeconds > 0
                  ? `Try refresh again in ${retrySeconds}s`
                  : "Try refresh again"}
              </Button>
            )}
          </section>
        )}
      </section>
      {edit && (
        <Modal title={edit} onClose={closeEdit}>
          <form onSubmit={saveField}>
            <label>
              {edit}
              <textarea
                rows={5}
                value={draft}
                onChange={(event) => {
                  editInstanceRef.current += 1;
                  setDraft(event.target.value);
                }}
              />
            </label>
            {state.readbackPending ? (
              <Button
                disabled={
                  state.commandSaving || isRefreshBusy || isRefreshPolling
                }
                onClick={() => void reloadRefreshResult()}
              >
                Reload saved website result
              </Button>
            ) : (
              state.profileKnownStale && <ReloadBrandDraft state={state} />
            )}
            {editRevision !== profile.revision && (
              <div role="alert">
                <p>
                  Brand details changed while this draft was open. Your text is
                  kept. Review the current saved value before applying it.
                </p>
                <p>
                  Current saved value:{" "}
                  {edit === "Website"
                    ? (profile.website?.value ?? "Empty")
                    : edit === "Pronunciation"
                      ? (profile.pronunciation.text?.value ?? "Empty")
                      : (profile.fields[fieldKeys[edit]]?.value ?? "Empty")}
                </p>
                <Button
                  disabled={
                    state.loading || state.profileKnownStale || state.saving
                  }
                  onClick={() => setEditRevision(profile.revision)}
                >
                  Apply my draft to the reviewed version
                </Button>
              </div>
            )}
            {state.error && (
              <p role="alert">
                {state.error}
                {state.conflicted && (
                  <>
                    {" "}
                    <Button onClick={() => void state.reloadForRebase()}>
                      Reload current version
                    </Button>
                  </>
                )}
              </p>
            )}
            <div className="modal-actions">
              <Button disabled={state.commandSaving} onClick={closeEdit}>
                Cancel
              </Button>
              <Button
                className="dark"
                type="submit"
                disabled={
                  state.saving ||
                  state.profileKnownStale ||
                  editRevision !== profile.revision
                }
              >
                {state.saving ? "Saving…" : "Save"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

function Rules({
  kind,
  profile,
  mutate,
  saving,
  workspaceKey,
}: {
  kind: "do" | "dont";
  profile: BrandProfile;
  mutate: BrandMutate;
  saving: boolean;
  workspaceKey: string;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const instanceRef = useRef(0);
  const activeWorkspaceKeyRef = useRef(workspaceKey);
  const workspaceScopeRef = useRef(workspaceKey);
  activeWorkspaceKeyRef.current = workspaceKey;
  useEffect(() => {
    if (workspaceScopeRef.current === workspaceKey) return;
    workspaceScopeRef.current = workspaceKey;
    instanceRef.current += 1;
    setText("");
    setError("");
  }, [workspaceKey]);
  const label = kind === "do" ? "Do" : "Don't";
  const rules = profile.rules
    .filter((rule) => rule.kind === kind)
    .sort((a, b) => a.ordinal - b.ordinal);
  return (
    <div className="rules">
      <div className="split-heading">
        <span>{label}</span>
        <small>{rules.length} of 10</small>
      </div>
      {!rules.length && <p className="muted">None yet</p>}
      {rules.map((rule: BrandRule) => (
        <div className="info-row" key={rule.id}>
          <span>{rule.text}</span>
          <button
            className="icon-button"
            aria-label={`Remove ${label}: ${rule.text}`}
            type="button"
            disabled={saving}
            onClick={async () => {
              const token: CompletionToken = {
                workspaceKey,
                instance: instanceRef.current,
              };
              setError("");
              try {
                await mutate(
                  `/api/brand/:workspaceId/rules/${rule.id}`,
                  "DELETE",
                  {},
                  { token, currentInstance: () => instanceRef.current },
                );
              } catch (caught) {
                if (
                  isCompletionCurrent(
                    token,
                    activeWorkspaceKeyRef.current,
                    instanceRef.current,
                  )
                )
                  setError(errorMessage(caught));
              }
            }}
          >
            <Icon name="close" size={17} />
          </button>
        </div>
      ))}
      <form
        className="inline"
        onSubmit={async (event) => {
          event.preventDefault();
          const token: CompletionToken = {
            workspaceKey,
            instance: instanceRef.current,
          };
          setError("");
          try {
            const response = await mutate(
              "/api/brand/:workspaceId/rules",
              "POST",
              { kind, text },
              { token, currentInstance: () => instanceRef.current },
            );
            if (
              !response ||
              !isCompletionCurrent(
                token,
                activeWorkspaceKeyRef.current,
                instanceRef.current,
              )
            )
              return;
            setText("");
          } catch (caught) {
            if (
              isCompletionCurrent(
                token,
                activeWorkspaceKeyRef.current,
                instanceRef.current,
              )
            )
              setError(errorMessage(caught));
          }
        }}
      >
        <input
          aria-label={`Add a ${kind} rule`}
          maxLength={500}
          placeholder={
            kind === "do"
              ? "Add a do, like Keep it casual"
              : "Add a don't, like No emojis"
          }
          value={text}
          onChange={(event) => {
            instanceRef.current += 1;
            setText(event.target.value);
          }}
        />
        <Button
          type="submit"
          disabled={saving || !text.trim() || rules.length >= 10}
        >
          Add
        </Button>
      </form>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function BrandProductsClient(props: ClientProps) {
  const state = useBrandProfile(props);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [price, setPrice] = useState("");
  const [serviceDescription, setServiceDescription] = useState<string | null>(
    null,
  );
  const [serviceRevision, setServiceRevision] = useState<number | null>(null);
  const [formError, setFormError] = useState("");
  const [selectedPhotoFiles, setSelectedPhotoFiles] = useState<File[]>([]);
  const [readyPhotos, setReadyPhotos] = useState<ReadyBrandUpload[]>([]);
  const [selectedDemoFile, setSelectedDemoFile] = useState<File | null>(null);
  const [readyDemo, setReadyDemo] = useState<ReadyBrandUpload | null>(null);
  const [photoUploadProgress, setPhotoUploadProgress] =
    useState<BrandUploadProgress | null>(null);
  const [photoUploadError, setPhotoUploadError] = useState("");
  const [photoManager, setPhotoManager] =
    useState<ProductPhotoManagerState | null>(null);
  const [productDemoManager, setProductDemoManager] =
    useState<ProductDemoManagerState | null>(null);
  const workspaceKey = `${props.workspace.id ?? ""}:${props.workspace.generation}`;
  const activeWorkspaceKeyRef = useRef(workspaceKey);
  const workspaceScopeRef = useRef(workspaceKey);
  const productFormInstanceRef = useRef(0);
  const serviceDraftInstanceRef = useRef(0);
  const photoUploadInstanceRef = useRef(0);
  const photoUploadAbortRef = useRef<AbortController | null>(null);
  const photoManagerInstanceRef = useRef(0);
  const photoManagerAbortRef = useRef<AbortController | null>(null);
  const productDemoManagerInstanceRef = useRef(0);
  const productDemoUploadAbortRef = useRef<AbortController | null>(null);
  activeWorkspaceKeyRef.current = workspaceKey;
  useEffect(() => {
    if (workspaceScopeRef.current !== workspaceKey) {
      workspaceScopeRef.current = workspaceKey;
      productFormInstanceRef.current += 1;
      serviceDraftInstanceRef.current += 1;
      photoUploadInstanceRef.current += 1;
      photoManagerInstanceRef.current += 1;
      productDemoManagerInstanceRef.current += 1;
      photoUploadAbortRef.current?.abort();
      photoUploadAbortRef.current = null;
      photoManagerAbortRef.current?.abort();
      photoManagerAbortRef.current = null;
      productDemoUploadAbortRef.current?.abort();
      productDemoUploadAbortRef.current = null;
      setPhotoManager(null);
      setProductDemoManager(null);
      setOpen(false);
      setName("");
      setDescription("");
      setPrice("");
      setServiceDescription(null);
      setServiceRevision(null);
      setFormError("");
      setSelectedPhotoFiles([]);
      setReadyPhotos([]);
      setSelectedDemoFile(null);
      setReadyDemo(null);
      setPhotoUploadProgress(null);
      setPhotoUploadError("");
    }
    return () => {
      photoUploadInstanceRef.current += 1;
      photoUploadAbortRef.current?.abort();
      photoUploadAbortRef.current = null;
      photoManagerInstanceRef.current += 1;
      photoManagerAbortRef.current?.abort();
      photoManagerAbortRef.current = null;
      productDemoManagerInstanceRef.current += 1;
      productDemoUploadAbortRef.current?.abort();
      productDemoUploadAbortRef.current = null;
    };
  }, [workspaceKey]);
  const profile = state.profile;
  if (props.workspace.status === "loading" || (state.loading && !profile))
    return <p role="status">Loading your products…</p>;
  if (props.workspace.status !== "ready" || !profile)
    return (
      <section role="alert">
        {state.error || "Select an available workspace to view its products."}
        {state.error && (
          <Button onClick={() => void state.load()}>Try again</Button>
        )}
      </section>
    );
  const serviceText =
    serviceDescription ?? profile.serviceDescription?.value ?? "";
  const products: Product[] = profile.products.filter(
    (product) => !product.archivedAt,
  );
  const saveMode = async (value: string) => {
    try {
      const response = await state.mutate(
        "/api/brand/:workspaceId/profile",
        "PATCH",
        {
          patch: {
            sellingMode: value === "A service" ? "service" : "products",
          },
        },
      );
      if (!response || activeWorkspaceKeyRef.current !== workspaceKey) return;
      props.notify("Selling mode saved.");
    } catch {}
  };
  const saveService = async () => {
    if (
      state.loading ||
      state.saving ||
      state.profileKnownStale ||
      (serviceRevision !== null && serviceRevision !== profile.revision)
    )
      return;
    const token: CompletionToken = {
      workspaceKey,
      instance: serviceDraftInstanceRef.current,
    };
    try {
      const response = await state.mutate(
        "/api/brand/:workspaceId/profile",
        "PATCH",
        { patch: { serviceDescription: serviceText } },
        {
          token,
          currentInstance: () => serviceDraftInstanceRef.current,
        },
      );
      if (
        !response ||
        !isCompletionCurrent(
          token,
          activeWorkspaceKeyRef.current,
          serviceDraftInstanceRef.current,
        )
      )
        return;
      setServiceDescription(null);
      setServiceRevision(null);
      props.notify("Service description saved.");
    } catch {}
  };
  const closeProductForm = () => {
    productFormInstanceRef.current += 1;
    photoUploadInstanceRef.current += 1;
    photoUploadAbortRef.current?.abort();
    photoUploadAbortRef.current = null;
    setOpen(false);
    setName("");
    setDescription("");
    setPrice("");
    setSelectedPhotoFiles([]);
    setReadyPhotos([]);
    setSelectedDemoFile(null);
    setReadyDemo(null);
    setPhotoUploadProgress(null);
    setPhotoUploadError("");
    setFormError("");
  };
  const handleProductPhotos = (files: File[]) => {
    productFormInstanceRef.current += 1;
    photoUploadInstanceRef.current += 1;
    photoUploadAbortRef.current?.abort();
    photoUploadAbortRef.current = null;
    setSelectedPhotoFiles(files);
    setReadyPhotos([]);
    setPhotoUploadProgress(null);
    const totalFiles = files.length + (selectedDemoFile ? 1 : 0);
    const invalid = files.find(
      (file) =>
        !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
        file.size < 1 ||
        file.size > 10_485_760,
    );
    setPhotoUploadError(
      totalFiles > 20
        ? "A product can include up to 20 selected files, including its demo. Remove files before choosing more."
        : invalid
          ? `${invalid.name}: choose a JPG, PNG, or WebP image no larger than 10 MiB.`
          : "",
    );
  };
  const handleProductDemo = (file: File | null) => {
    productFormInstanceRef.current += 1;
    photoUploadInstanceRef.current += 1;
    photoUploadAbortRef.current?.abort();
    photoUploadAbortRef.current = null;
    setSelectedDemoFile(file);
    setReadyDemo(null);
    setPhotoUploadProgress(null);
    const totalFiles = selectedPhotoFiles.length + (file ? 1 : 0);
    setPhotoUploadError(
      totalFiles > 20
        ? "A product can include up to 20 selected files, including its demo. Remove files before choosing the demo."
        : file &&
            (!["video/mp4", "video/quicktime"].includes(file.type) ||
              file.size < 1 ||
              file.size > 104_857_600)
          ? `${file.name}: choose an MP4 or MOV demo video no larger than 100 MiB and 30 seconds.`
          : "",
    );
  };
  const productPhotoManager =
    photoManager?.workspaceKey === workspaceKey ? photoManager : null;
  const photoOrderDirty =
    !!productPhotoManager &&
    (productPhotoManager.items.length !==
      productPhotoManager.originalIds.length ||
      productPhotoManager.items.some(
        (item, index) => item.id !== productPhotoManager.originalIds[index],
      ));
  const isPhotoManagerCurrent = (instance: number) =>
    activeWorkspaceKeyRef.current === workspaceKey &&
    photoManagerInstanceRef.current === instance;
  const updatePhotoManager = (
    instance: number,
    update: Partial<ProductPhotoManagerState>,
  ) => {
    if (!isPhotoManagerCurrent(instance)) return;
    setPhotoManager((current) =>
      current?.instance === instance ? { ...current, ...update } : current,
    );
  };
  const loadProductPhotoCollection = async (
    productId: string,
    instance: number,
    signal: AbortSignal,
  ) => {
    updatePhotoManager(instance, { loading: true, error: "" });
    try {
      const currentProfile = await props.request<BrandProfile>(
        "/api/brand/:workspaceId/profile",
        { method: "GET", cache: "no-store", signal },
      );
      if (!isPhotoManagerCurrent(instance) || signal.aborted) return;
      state.acceptProfile(currentProfile);
      const items: BrandMediaView[] = [];
      const seenIds = new Set<string>();
      let cursor: string | null = null;
      let complete = false;
      for (let pageNumber = 0; pageNumber < 3; pageNumber += 1) {
        const query = new URLSearchParams({
          usage: "product_image",
          productId,
          limit: "24",
        });
        if (cursor) query.set("cursor", cursor);
        const page = await props.request<BrandMediaPage>(
          `/api/brand/:workspaceId/media?${query.toString()}`,
          { method: "GET", cache: "no-store", signal },
        );
        if (!isPhotoManagerCurrent(instance) || signal.aborted) return;
        if (!Array.isArray(page.items) || page.items.length > 24)
          throw new Error("Creative returned an invalid product photo page.");
        for (const item of page.items) {
          if (
            item.usage !== "product_image" ||
            item.productId !== productId ||
            !item.id ||
            seenIds.has(item.id)
          )
            throw new Error("Creative returned an invalid product photo list.");
          seenIds.add(item.id);
          items.push(item);
          if (items.length > 50)
            throw new Error("This product has more than 50 ordered photos.");
        }
        if (!page.nextCursor) {
          complete = true;
          break;
        }
        cursor = page.nextCursor;
      }
      if (!complete)
        throw new Error(
          "Photo list is longer than the supported 50-item order.",
        );
      items.sort(
        (left, right) =>
          left.ordinal - right.ordinal || left.id.localeCompare(right.id),
      );
      updatePhotoManager(instance, {
        revision: currentProfile.revision,
        items,
        originalIds: items.map((item) => item.id),
        loading: false,
        error: "",
      });
    } catch (caught) {
      if (!signal.aborted && isPhotoManagerCurrent(instance))
        updatePhotoManager(instance, {
          loading: false,
          error: errorMessage(caught),
        });
    }
  };
  const openProductPhotoManager = (product: Product) => {
    photoManagerAbortRef.current?.abort();
    const controller = new AbortController();
    photoManagerAbortRef.current = controller;
    const instance = photoManagerInstanceRef.current + 1;
    photoManagerInstanceRef.current = instance;
    setPhotoManager({
      workspaceKey,
      instance,
      productId: product.id,
      productName: product.name,
      revision: profile.revision,
      items: [],
      originalIds: [],
      loading: true,
      saving: false,
      error: "",
    });
    void loadProductPhotoCollection(product.id, instance, controller.signal);
  };
  const loadSavedProductDemo = async (productId: string, instance: number) => {
    const isCurrent = () =>
      activeWorkspaceKeyRef.current === workspaceKey &&
      productDemoManagerInstanceRef.current === instance;
    const update = (patch: Partial<ProductDemoManagerState>) => {
      if (!isCurrent()) return;
      setProductDemoManager((current) =>
        current?.instance === instance ? { ...current, ...patch } : current,
      );
    };
    update({ loadingSavedDemo: true, savedDemoError: "" });
    try {
      const page = await props.request<BrandMediaPage>(
        `/api/brand/:workspaceId/media?${new URLSearchParams({
          usage: "demo",
          productId,
          limit: "24",
        }).toString()}`,
        { method: "GET", cache: "no-store" },
      );
      if (
        !Array.isArray(page.items) ||
        page.items.length > 1 ||
        page.nextCursor !== null ||
        page.items.some(
          (item) => item.usage !== "demo" || item.productId !== productId,
        )
      )
        throw new Error("The saved demo response is incomplete or invalid.");
      update({ attached: page.items[0] ?? null, loadingSavedDemo: false });
    } catch (caught) {
      update({ loadingSavedDemo: false, savedDemoError: errorMessage(caught) });
    }
  };
  const openProductDemoManager = (product: Product) => {
    productDemoUploadAbortRef.current?.abort();
    productDemoUploadAbortRef.current = null;
    const instance = productDemoManagerInstanceRef.current + 1;
    productDemoManagerInstanceRef.current = instance;
    const attached =
      state.context?.media.find(
        (item) => item.usage === "demo" && item.productId === product.id,
      ) ?? null;
    setProductDemoManager({
      instance,
      productId: product.id,
      productName: product.name,
      revision: profile.revision,
      file: null,
      selectionInvalid: false,
      asset: null,
      attached,
      loadingSavedDemo: true,
      savedDemoError: "",
      uploading: false,
      saving: false,
      error: "",
    });
    void loadSavedProductDemo(product.id, instance);
  };
  const closeProductDemoManager = () => {
    productDemoManagerInstanceRef.current += 1;
    productDemoUploadAbortRef.current?.abort();
    productDemoUploadAbortRef.current = null;
    setProductDemoManager(null);
  };
  const demoNeedsReload =
    productDemoManager !== null &&
    (state.profileKnownStale ||
      state.conflicted ||
      productDemoManager.revision !== profile.revision);
  const reloadProductDemoForRebase = async () => {
    if (
      !productDemoManager ||
      productDemoManager.saving ||
      productDemoManager.uploading ||
      productDemoManager.loadingSavedDemo ||
      state.loading
    )
      return;
    const manager = productDemoManager;
    setProductDemoManager({ ...manager, saving: true, error: "" });
    try {
      const currentProfile = await state.reloadForRebase();
      const isCurrent = () =>
        activeWorkspaceKeyRef.current === workspaceKey &&
        productDemoManagerInstanceRef.current === manager.instance;
      if (!isCurrent()) return;
      if (
        !currentProfile ||
        currentProfile.revision !== state.currentProfile()?.revision ||
        !currentProfile.products.some(
          (product) => product.id === manager.productId && !product.archivedAt,
        )
      )
        throw new Error(
          "Could not verify the current product. Reload before changing its demo.",
        );
      // A newer profile may have a different attachment. Recheck it before
      // offering replacement or removal, retaining the local upload.
      await loadSavedProductDemo(manager.productId, manager.instance);
      if (!isCurrent()) return;
      setProductDemoManager((current) =>
        current?.instance === manager.instance
          ? {
              ...current,
              revision: currentProfile.revision,
              saving: false,
              error: "",
            }
          : current,
      );
    } catch (caught) {
      if (
        activeWorkspaceKeyRef.current === workspaceKey &&
        productDemoManagerInstanceRef.current === manager.instance
      )
        setProductDemoManager((current) =>
          current?.instance === manager.instance
            ? { ...current, saving: false, error: errorMessage(caught) }
            : current,
        );
    }
  };
  const closeProductPhotoManager = () => {
    photoManagerInstanceRef.current += 1;
    photoManagerAbortRef.current?.abort();
    photoManagerAbortRef.current = null;
    setPhotoManager(null);
  };
  const moveProductPhoto = (linkId: string, destination: number) => {
    if (!productPhotoManager || productPhotoManager.saving) return;
    const from = productPhotoManager.items.findIndex(
      (item) => item.id === linkId,
    );
    if (
      from < 0 ||
      destination < 0 ||
      destination >= productPhotoManager.items.length
    )
      return;
    const items = [...productPhotoManager.items];
    const [item] = items.splice(from, 1);
    if (!item) return;
    items.splice(destination, 0, item);
    updatePhotoManager(productPhotoManager.instance, { items, error: "" });
  };
  const saveProductPhotoOrder = async () => {
    if (
      !productPhotoManager ||
      productPhotoManager.loading ||
      productPhotoManager.saving
    )
      return;
    const manager = productPhotoManager;
    const linkIds = manager.items.map((item) => item.id);
    if (
      linkIds.length === manager.originalIds.length &&
      linkIds.every((id, index) => id === manager.originalIds[index])
    )
      return;
    const token: CompletionToken = {
      workspaceKey: manager.workspaceKey,
      instance: manager.instance,
    };
    const completion = {
      token,
      currentInstance: () => photoManagerInstanceRef.current,
    };
    updatePhotoManager(manager.instance, { saving: true, error: "" });
    try {
      const receipt = await state.command<BrandMediaOrderReceipt>(
        "/api/brand/:workspaceId/media/order",
        "PUT",
        {
          usage: "product_image",
          productId: manager.productId,
          linkIds,
        },
        manager.revision,
        completion,
      );
      if (!receipt || !isPhotoManagerCurrent(manager.instance)) return;
      if (
        receipt.result.length !== linkIds.length ||
        receipt.result.some((id, index) => id !== linkIds[index])
      )
        throw new Error("Creative returned a different saved photo order.");
      updatePhotoManager(manager.instance, {
        revision: receipt.revision,
        originalIds: [...linkIds],
        items: manager.items.map((item, index) => ({
          ...item,
          ordinal: index,
          isMain: false,
        })),
        saving: false,
        error: "",
      });
      props.notify("Product photo order saved.");
      void state.load();
      const controller = new AbortController();
      photoManagerAbortRef.current?.abort();
      photoManagerAbortRef.current = controller;
      await loadProductPhotoCollection(
        manager.productId,
        manager.instance,
        controller.signal,
      );
    } catch (caught) {
      if (isPhotoManagerCurrent(manager.instance))
        updatePhotoManager(manager.instance, {
          saving: false,
          error: errorMessage(caught),
        });
    }
  };
  const reloadProductPhotoOrder = async () => {
    if (!productPhotoManager) return;
    const manager = productPhotoManager;
    await state.reloadForRebase();
    if (!isPhotoManagerCurrent(manager.instance)) return;
    photoManagerAbortRef.current?.abort();
    const controller = new AbortController();
    photoManagerAbortRef.current = controller;
    await loadProductPhotoCollection(
      manager.productId,
      manager.instance,
      controller.signal,
    );
  };
  const saveProductDemo = async () => {
    if (
      !productDemoManager ||
      demoNeedsReload ||
      productDemoManager.uploading ||
      productDemoManager.saving ||
      productDemoManager.loadingSavedDemo ||
      productDemoManager.savedDemoError
    )
      return;
    let manager = productDemoManager;
    let asset = manager.asset;
    if (manager.file && !asset) {
      const port = props.mediaUploadPort;
      const workspaceId = props.workspace.id;
      if (!port || !workspaceId) {
        setProductDemoManager({
          ...manager,
          error: "Creative uploads are unavailable.",
        });
        return;
      }
      setProductDemoManager({ ...manager, uploading: true, error: "" });
      const controller = new AbortController();
      productDemoUploadAbortRef.current = controller;
      try {
        const uploads = await port.uploadFiles({
          workspaceId,
          generation: props.workspace.generation,
          purpose: "product_demo",
          files: [manager.file],
          signal: controller.signal,
        });
        if (
          controller.signal.aborted ||
          activeWorkspaceKeyRef.current !== workspaceKey ||
          productDemoManagerInstanceRef.current !== manager.instance
        )
          return;
        if (!validReadyUploads(uploads, 1))
          throw new Error(
            "Creative has not verified this demo video as ready.",
          );
        asset = uploads[0] ?? null;
        manager = { ...manager, asset };
        setProductDemoManager(manager);
      } catch (caught) {
        if (
          !controller.signal.aborted &&
          activeWorkspaceKeyRef.current === workspaceKey &&
          productDemoManagerInstanceRef.current === manager.instance
        )
          setProductDemoManager((current) =>
            current?.instance === manager.instance
              ? { ...current, uploading: false, error: errorMessage(caught) }
              : current,
          );
        return;
      }
    }
    if (!asset) {
      setProductDemoManager({
        ...manager,
        error: "Choose a demo video to attach.",
      });
      return;
    }
    setProductDemoManager({
      ...manager,
      asset,
      uploading: false,
      saving: true,
      error: "",
    });
    try {
      const completion = {
        token: { workspaceKey, instance: manager.instance },
        currentInstance: () => productDemoManagerInstanceRef.current,
      };
      const response = await state.command<MutationResult>(
        `/api/brand/:workspaceId/products/${manager.productId}/demo`,
        "PUT",
        { assetId: asset.assetId, expectedAssetVersion: asset.version },
        manager.revision,
        completion,
      );
      if (
        !response ||
        activeWorkspaceKeyRef.current !== workspaceKey ||
        productDemoManagerInstanceRef.current !== manager.instance
      )
        return;
      state.acceptProfile(response.profile);
      setProductDemoManager(null);
      void state.load();
      props.notify("Product demo video saved.");
    } catch (caught) {
      if (
        activeWorkspaceKeyRef.current === workspaceKey &&
        productDemoManagerInstanceRef.current === manager.instance
      )
        setProductDemoManager((current) =>
          current?.instance === manager.instance
            ? { ...current, saving: false, asset, error: errorMessage(caught) }
            : current,
        );
    }
  };
  const detachProductDemo = async () => {
    if (
      !productDemoManager?.attached ||
      demoNeedsReload ||
      productDemoManager.saving ||
      productDemoManager.uploading ||
      productDemoManager.loadingSavedDemo ||
      productDemoManager.savedDemoError
    )
      return;
    const manager = productDemoManager;
    setProductDemoManager({ ...manager, saving: true, error: "" });
    try {
      const completion = {
        token: { workspaceKey, instance: manager.instance },
        currentInstance: () => productDemoManagerInstanceRef.current,
      };
      const response = await state.command<MutationResult>(
        `/api/brand/:workspaceId/products/${manager.productId}/demo`,
        "DELETE",
        {},
        manager.revision,
        completion,
      );
      if (
        !response ||
        activeWorkspaceKeyRef.current !== workspaceKey ||
        productDemoManagerInstanceRef.current !== manager.instance
      )
        return;
      state.acceptProfile(response.profile);
      setProductDemoManager(null);
      void state.load();
      props.notify("Product demo video detached.");
    } catch (caught) {
      if (
        activeWorkspaceKeyRef.current === workspaceKey &&
        productDemoManagerInstanceRef.current === manager.instance
      )
        setProductDemoManager((current) =>
          current?.instance === manager.instance
            ? { ...current, saving: false, error: errorMessage(caught) }
            : current,
        );
    }
  };
  return (
    <>
      <BrandContextStatus state={state} />
      {state.error && (
        <p role="alert" className="field-note">
          {state.error}
          {state.conflicted && (
            <>
              {" "}
              <Button onClick={() => void state.reloadForRebase()}>
                Reload current version
              </Button>
            </>
          )}
        </p>
      )}
      <section className="surface section-space">
        <h2 className="label">What you sell</h2>
        <Pills
          items={["Products", "A service"]}
          value={profile.sellingMode === "service" ? "A service" : "Products"}
          onChange={(value) => void saveMode(value)}
        />
        <p>
          Choose which saved offer knowledge applies to new content. Your
          products and service details remain saved when you switch.
        </p>
        {profile.sellingMode === "service" && (
          <>
            <label>
              Describe your service
              <textarea
                rows={4}
                placeholder="What do you offer?"
                value={serviceText}
                onChange={(event) => {
                  serviceDraftInstanceRef.current += 1;
                  if (serviceRevision === null)
                    setServiceRevision(profile.revision);
                  setServiceDescription(event.target.value);
                }}
              />
            </label>
            {serviceRevision !== null &&
              serviceRevision !== profile.revision && (
                <div role="alert">
                  <p>
                    The saved service description changed. Your draft is kept.
                    Current saved description:{" "}
                    {profile.serviceDescription?.value ?? "Empty"}
                  </p>
                  <Button
                    disabled={
                      state.loading || state.profileKnownStale || state.saving
                    }
                    onClick={() => setServiceRevision(profile.revision)}
                  >
                    Apply my service draft to the reviewed version
                  </Button>
                </div>
              )}
            <Button
              className="dark"
              disabled={
                state.saving ||
                state.loading ||
                state.profileKnownStale ||
                (serviceRevision !== null &&
                  serviceRevision !== profile.revision) ||
                serviceText === (profile.serviceDescription?.value ?? "")
              }
              onClick={() => void saveService()}
            >
              {state.saving ? "Saving…" : "Save service details"}
            </Button>
          </>
        )}
      </section>
      <section className="surface section-space">
        <div className="split-heading">
          <div>
            <h2 className="label">Products</h2>
            <p>{products.length} products, up to 24</p>
          </div>
          <Button
            disabled={products.length >= 24}
            onClick={() => {
              photoUploadInstanceRef.current += 1;
              photoUploadAbortRef.current?.abort();
              photoUploadAbortRef.current = null;
              setName("");
              setDescription("");
              setPrice("");
              setSelectedPhotoFiles([]);
              setReadyPhotos([]);
              setSelectedDemoFile(null);
              setReadyDemo(null);
              setPhotoUploadProgress(null);
              setPhotoUploadError("");
              productFormInstanceRef.current += 1;
              setOpen(true);
              setFormError("");
            }}
          >
            Add product
          </Button>
        </div>
        {products.length ? (
          products.map((product) => (
            <InfoRow
              key={product.id}
              title={product.name}
              description={
                [product.description, product.priceDisplay]
                  .filter(Boolean)
                  .join(" · ") || "No description or display price saved."
              }
            >
              {(() => {
                const context =
                  state.context?.revision === profile.revision
                    ? state.context
                    : null;
                const mediaAvailable = context?.mediaAvailable === true;
                const image = context?.media.find(
                  (item) =>
                    item.usage === "product_image" &&
                    item.productId === product.id &&
                    item.isMain,
                );
                const demo = context?.media.find(
                  (item) =>
                    item.usage === "demo" && item.productId === product.id,
                );
                return (
                  <>
                    {image?.availability === "ready" && image.previewUrl ? (
                      <a
                        href={image.previewUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        View main product image
                      </a>
                    ) : image ? (
                      <span className="field-note">
                        Main image is {image.availability}.
                      </span>
                    ) : mediaAvailable ? (
                      context?.mediaNextCursor ? (
                        <span className="field-note">
                          This summary may not include the main photo. Open
                          Manage photos to check.
                        </span>
                      ) : (
                        <span className="field-note">
                          No main image on file.
                        </span>
                      )
                    ) : (
                      <span className="field-note">
                        Photo ordering is unavailable until Creative media
                        access is connected.
                      </span>
                    )}
                    {demo?.availability === "ready" && demo.previewUrl ? (
                      <a
                        href={demo.previewUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        View product demo video
                      </a>
                    ) : demo ? (
                      <span className="field-note">
                        Product demo is {demo.availability}.
                      </span>
                    ) : mediaAvailable && context?.mediaNextCursor === null ? (
                      <span className="field-note">
                        No product demo on file.
                      </span>
                    ) : (
                      <span className="field-note">
                        Open Manage demo video to check for a saved demo.
                      </span>
                    )}
                    <Button
                      disabled={!mediaAvailable || state.saving}
                      onClick={() => openProductPhotoManager(product)}
                    >
                      Manage photos
                    </Button>
                    <Button
                      disabled={state.saving}
                      onClick={() => openProductDemoManager(product)}
                    >
                      Manage demo video
                    </Button>
                  </>
                );
              })()}
              <Button
                disabled={state.saving}
                onClick={async () => {
                  try {
                    const response = await state.mutate(
                      `/api/brand/:workspaceId/products/${product.id}`,
                      "DELETE",
                      {},
                    );
                    if (
                      !response ||
                      activeWorkspaceKeyRef.current !== workspaceKey
                    )
                      return;
                    props.notify("Product removed from active products.");
                  } catch {}
                }}
              >
                Remove
              </Button>
            </InfoRow>
          ))
        ) : (
          <p>No products on file yet.</p>
        )}
        {!props.mediaUploadPort && (
          <p className="field-note">
            Product photo uploads are unavailable until Creative’s workspace
            upload port is connected.
          </p>
        )}
      </section>
      {open && (
        <Modal title="Add product" onClose={closeProductForm}>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              if (
                state.profileKnownStale ||
                state.saving ||
                state.loading ||
                photoUploadProgress
              )
                return;
              setFormError("");
              const totalSelectedFiles =
                selectedPhotoFiles.length + (selectedDemoFile ? 1 : 0);
              const invalidPhoto = selectedPhotoFiles.find(
                (file) =>
                  !["image/jpeg", "image/png", "image/webp"].includes(
                    file.type,
                  ) ||
                  file.size < 1 ||
                  file.size > 10_485_760,
              );
              const invalidDemo =
                selectedDemoFile &&
                (!["video/mp4", "video/quicktime"].includes(
                  selectedDemoFile.type,
                ) ||
                  selectedDemoFile.size < 1 ||
                  selectedDemoFile.size > 104_857_600);
              if (totalSelectedFiles > 20 || invalidPhoto || invalidDemo) {
                setPhotoUploadError(
                  totalSelectedFiles > 20
                    ? "A product can include up to 20 selected files, including its demo. Remove files before saving."
                    : invalidPhoto
                      ? `${invalidPhoto.name}: choose a JPG, PNG, or WebP image no larger than 10 MiB.`
                      : `${selectedDemoFile?.name ?? "Demo video"}: choose an MP4 or MOV no larger than 100 MiB and 30 seconds.`,
                );
                return;
              }
              const token: CompletionToken = {
                workspaceKey,
                instance: productFormInstanceRef.current,
              };
              const completion = {
                token,
                currentInstance: () => productFormInstanceRef.current,
              };
              let photos = readyPhotos;
              let demo = readyDemo;
              if (
                selectedPhotoFiles.length > 0 &&
                photos.length !== selectedPhotoFiles.length
              ) {
                const port = props.mediaUploadPort;
                const workspaceId = props.workspace.id;
                if (!port || !workspaceId) {
                  setPhotoUploadError(
                    "Creative workspace uploads are not connected.",
                  );
                  return;
                }
                photoUploadAbortRef.current?.abort();
                const controller = new AbortController();
                photoUploadAbortRef.current = controller;
                const uploadInstance = photoUploadInstanceRef.current + 1;
                photoUploadInstanceRef.current = uploadInstance;
                setPhotoUploadError("");
                setPhotoUploadProgress({
                  phase: "uploading",
                  completedFiles: 0,
                  totalFiles: selectedPhotoFiles.length,
                });
                try {
                  const uploads = await port.uploadFiles({
                    workspaceId,
                    generation: props.workspace.generation,
                    purpose: "product_image",
                    files: selectedPhotoFiles,
                    signal: controller.signal,
                    onProgress: (progress) => {
                      if (
                        !controller.signal.aborted &&
                        activeWorkspaceKeyRef.current === workspaceKey &&
                        photoUploadInstanceRef.current === uploadInstance
                      )
                        setPhotoUploadProgress(progress);
                    },
                  });
                  if (
                    controller.signal.aborted ||
                    activeWorkspaceKeyRef.current !== workspaceKey ||
                    photoUploadInstanceRef.current !== uploadInstance
                  )
                    return;
                  if (!validReadyUploads(uploads, selectedPhotoFiles.length))
                    throw new Error(
                      "Creative did not return a ready result for every selected photo.",
                    );
                  photos = uploads;
                  setReadyPhotos(uploads);
                  setPhotoUploadProgress(null);
                  if (
                    !isCompletionCurrent(
                      token,
                      activeWorkspaceKeyRef.current,
                      productFormInstanceRef.current,
                    )
                  )
                    return;
                } catch (caught) {
                  if (
                    !controller.signal.aborted &&
                    activeWorkspaceKeyRef.current === workspaceKey &&
                    photoUploadInstanceRef.current === uploadInstance
                  ) {
                    setPhotoUploadProgress(null);
                    setPhotoUploadError(errorMessage(caught));
                  }
                  return;
                }
              }
              if (selectedDemoFile && !demo) {
                const port = props.mediaUploadPort;
                const workspaceId = props.workspace.id;
                if (!port || !workspaceId) {
                  setPhotoUploadError(
                    "Creative workspace uploads are not connected.",
                  );
                  return;
                }
                photoUploadAbortRef.current?.abort();
                const controller = new AbortController();
                photoUploadAbortRef.current = controller;
                const uploadInstance = photoUploadInstanceRef.current + 1;
                photoUploadInstanceRef.current = uploadInstance;
                setPhotoUploadError("");
                setPhotoUploadProgress({
                  phase: "uploading",
                  completedFiles: photos.length,
                  totalFiles: totalSelectedFiles,
                });
                try {
                  const uploads = await port.uploadFiles({
                    workspaceId,
                    generation: props.workspace.generation,
                    purpose: "product_demo",
                    files: [selectedDemoFile],
                    signal: controller.signal,
                    onProgress: (progress) => {
                      if (
                        !controller.signal.aborted &&
                        activeWorkspaceKeyRef.current === workspaceKey &&
                        photoUploadInstanceRef.current === uploadInstance
                      )
                        setPhotoUploadProgress({
                          ...progress,
                          completedFiles:
                            photos.length + progress.completedFiles,
                          totalFiles: totalSelectedFiles,
                        });
                    },
                  });
                  if (
                    controller.signal.aborted ||
                    activeWorkspaceKeyRef.current !== workspaceKey ||
                    photoUploadInstanceRef.current !== uploadInstance
                  )
                    return;
                  if (!validReadyUploads(uploads, 1))
                    throw new Error(
                      "Creative did not return a ready result for the selected demo video.",
                    );
                  demo = uploads[0] ?? null;
                  setReadyDemo(demo);
                  setPhotoUploadProgress(null);
                  if (
                    !isCompletionCurrent(
                      token,
                      activeWorkspaceKeyRef.current,
                      productFormInstanceRef.current,
                    )
                  )
                    return;
                } catch (caught) {
                  if (
                    !controller.signal.aborted &&
                    activeWorkspaceKeyRef.current === workspaceKey &&
                    photoUploadInstanceRef.current === uploadInstance
                  ) {
                    setPhotoUploadProgress(null);
                    setPhotoUploadError(errorMessage(caught));
                  }
                  return;
                }
              }
              try {
                const response = await state.mutate(
                  "/api/brand/:workspaceId/products",
                  "POST",
                  {
                    name,
                    description,
                    priceDisplay: price,
                    ...(photos.length
                      ? {
                          photos: photos.map((photo) => ({
                            assetId: photo.assetId,
                            expectedAssetVersion: photo.version,
                          })),
                        }
                      : {}),
                    ...(demo
                      ? {
                          demo: {
                            assetId: demo.assetId,
                            expectedAssetVersion: demo.version,
                          },
                        }
                      : {}),
                  },
                  completion,
                );
                if (
                  !response ||
                  !isCompletionCurrent(
                    token,
                    activeWorkspaceKeyRef.current,
                    productFormInstanceRef.current,
                  )
                )
                  return;
                const photoCount = photos.length;
                const hasDemo = !!demo;
                closeProductForm();
                void state.load();
                props.notify(
                  photoCount || hasDemo
                    ? `Product saved with ${photoCount} ready photo${photoCount === 1 ? "" : "s"}${
                        hasDemo
                          ? `${photoCount ? " and a" : "A"} ready demo video`
                          : ""
                      }.`
                    : "Product saved.",
                );
              } catch (caught) {
                if (
                  isCompletionCurrent(
                    token,
                    activeWorkspaceKeyRef.current,
                    productFormInstanceRef.current,
                  )
                )
                  setFormError(errorMessage(caught));
              }
            }}
          >
            <label>
              Product name
              <input
                required
                maxLength={200}
                value={name}
                onChange={(event) => {
                  productFormInstanceRef.current += 1;
                  setName(event.target.value);
                }}
              />
            </label>
            <label>
              Description
              <textarea
                rows={3}
                maxLength={4000}
                value={description}
                onChange={(event) => {
                  productFormInstanceRef.current += 1;
                  setDescription(event.target.value);
                }}
              />
            </label>
            <label>
              Display price
              <input
                maxLength={200}
                value={price}
                onChange={(event) => {
                  productFormInstanceRef.current += 1;
                  setPrice(event.target.value);
                }}
              />
            </label>
            {props.mediaUploadPort ? (
              <>
                <label>
                  Product photos
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    onChange={(event) => {
                      const files = Array.from(event.currentTarget.files ?? []);
                      event.currentTarget.value = "";
                      handleProductPhotos(files);
                    }}
                  />
                </label>
                <label>
                  Product demo video (optional)
                  <input
                    type="file"
                    accept="video/mp4,video/quicktime"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0] ?? null;
                      event.currentTarget.value = "";
                      handleProductDemo(file);
                    }}
                  />
                </label>
                <p className="field-note">
                  Up to 20 selected files total, including the demo. Photos may
                  be JPG, PNG, or WebP up to 10 MiB each. A demo may be MP4 or
                  MOV up to 100 MiB and 30 seconds; Creative checks the actual
                  file before it can be attached.
                </p>
              </>
            ) : (
              <p className="field-note">
                Photos can be added when Creative’s workspace upload port is
                connected. You can save the product without an image.
              </p>
            )}
            {selectedPhotoFiles.length > 0 && (
              <div className="field-note">
                <p>
                  {selectedPhotoFiles.length} selected photo
                  {selectedPhotoFiles.length === 1 ? "" : "s"} · not attached
                  yet
                </p>
                <ul>
                  {selectedPhotoFiles.map((file) => (
                    <li key={`${file.name}:${file.size}:${file.lastModified}`}>
                      {file.name}
                    </li>
                  ))}
                </ul>
                <Button onClick={() => handleProductPhotos([])}>
                  Remove selected photos
                </Button>
              </div>
            )}
            {readyPhotos.length > 0 && (
              <p role="status">
                Creative marked {readyPhotos.length} photo
                {readyPhotos.length === 1 ? "" : "s"} ready; Brand will attach
                them when this product saves.
              </p>
            )}
            {selectedDemoFile && (
              <div className="field-note">
                <p>
                  Product demo: {selectedDemoFile.name} ·{" "}
                  {readyDemo ? "ready" : "selected, not attached"}
                </p>
                <Button onClick={() => handleProductDemo(null)}>
                  Remove selected demo
                </Button>
              </div>
            )}
            {readyDemo && !selectedDemoFile && (
              <p role="status">
                Product demo is ready to attach when this product saves.
              </p>
            )}
            {photoUploadProgress && (
              <p role="status">
                {photoUploadProgress.phase === "uploading"
                  ? `Uploading selected media (${photoUploadProgress.completedFiles}/${photoUploadProgress.totalFiles})…`
                  : "Checking media readiness…"}
              </p>
            )}
            {photoUploadError && <p role="alert">{photoUploadError}</p>}
            {formError && <p role="alert">{formError}</p>}
            {state.profileKnownStale && <ReloadBrandDraft state={state} />}
            {formError && state.conflicted && (
              <div className="field-note">
                Reload the current version to rebase this draft, then retry.
                Your product details and selected photos will stay here.
                <Button
                  disabled={state.saving || state.loading}
                  onClick={() => {
                    setFormError("");
                    void state.reloadForRebase();
                  }}
                >
                  Reload current version
                </Button>
              </div>
            )}
            <div className="modal-actions">
              <Button onClick={closeProductForm}>Cancel</Button>
              <Button
                type="submit"
                className="dark"
                disabled={
                  state.saving ||
                  state.profileKnownStale ||
                  state.loading ||
                  !!photoUploadProgress ||
                  !name.trim()
                }
              >
                {state.saving ? "Saving…" : "Save product"}
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {productPhotoManager && (
        <Modal
          title={`Manage photos: ${productPhotoManager.productName}`}
          onClose={closeProductPhotoManager}
        >
          <p className="field-note">
            Reorder the full photo list. The saved order determines which ready
            image Creative returns as the main photo.
          </p>
          {productPhotoManager.loading && (
            <p role="status">Loading product photos…</p>
          )}
          {productPhotoManager.error && (
            <p role="alert">{productPhotoManager.error}</p>
          )}
          {!productPhotoManager.loading &&
            !productPhotoManager.error &&
            productPhotoManager.items.length === 0 && (
              <p>No photos are attached to this product.</p>
            )}
          {productPhotoManager.items.map((item, index) => (
            <article
              className="surface field-list"
              key={item.id}
              data-photo-link-id={item.id}
            >
              <div className="split-heading">
                <div>
                  <strong>Photo {index + 1}</strong>
                  <p>
                    {item.isMain
                      ? photoOrderDirty
                        ? "Current saved main photo"
                        : "Current main photo"
                      : item.availability === "ready" && index === 0
                        ? photoOrderDirty
                          ? "First in proposed order"
                          : "First in saved order"
                        : `Availability: ${item.availability}`}
                  </p>
                </div>
                {item.availability === "ready" && item.previewUrl ? (
                  <a href={item.previewUrl} target="_blank" rel="noreferrer">
                    View private preview
                  </a>
                ) : (
                  <span className="field-note">
                    Preview unavailable ({item.availability}).
                  </span>
                )}
              </div>
              <div className="inline">
                <Button
                  disabled={
                    productPhotoManager.loading ||
                    productPhotoManager.saving ||
                    index === 0
                  }
                  onClick={() => moveProductPhoto(item.id, 0)}
                >
                  Make first
                </Button>
                <Button
                  disabled={
                    productPhotoManager.loading ||
                    productPhotoManager.saving ||
                    index === 0
                  }
                  onClick={() => moveProductPhoto(item.id, index - 1)}
                >
                  Move up
                </Button>
                <Button
                  disabled={
                    productPhotoManager.loading ||
                    productPhotoManager.saving ||
                    index === productPhotoManager.items.length - 1
                  }
                  onClick={() => moveProductPhoto(item.id, index + 1)}
                >
                  Move down
                </Button>
              </div>
            </article>
          ))}
          {productPhotoManager.error && state.conflicted && (
            <div className="field-note">
              Reloading the current collection replaces this order draft.
              <Button
                disabled={productPhotoManager.loading || state.saving}
                onClick={() => void reloadProductPhotoOrder()}
              >
                Reload current order
              </Button>
            </div>
          )}
          {productPhotoManager.error && !state.conflicted && (
            <Button
              disabled={productPhotoManager.loading}
              onClick={() => void reloadProductPhotoOrder()}
            >
              Reload photos
            </Button>
          )}
          <div className="modal-actions">
            <Button onClick={closeProductPhotoManager}>Close</Button>
            <Button
              className="dark"
              disabled={
                productPhotoManager.loading ||
                productPhotoManager.saving ||
                productPhotoManager.items.length === 0 ||
                !photoOrderDirty
              }
              onClick={() => void saveProductPhotoOrder()}
            >
              {productPhotoManager.saving
                ? "Saving order…"
                : "Save photo order"}
            </Button>
          </div>
        </Modal>
      )}
      {productDemoManager && (
        <Modal
          title={`Manage demo video: ${productDemoManager.productName}`}
          onClose={closeProductDemoManager}
        >
          <p>
            Attach one optional MP4 or MOV demo video, up to 100 MiB and 30
            seconds. Creative verifies the media before Brand attaches it.
          </p>
          {productDemoManager.loadingSavedDemo && (
            <p role="status">Checking saved demo video…</p>
          )}
          {productDemoManager.savedDemoError && (
            <div className="field-note">
              <p role="alert">{productDemoManager.savedDemoError}</p>
              <Button
                disabled={productDemoManager.saving}
                onClick={() =>
                  void loadSavedProductDemo(
                    productDemoManager.productId,
                    productDemoManager.instance,
                  )
                }
              >
                Retry saved demo read
              </Button>
            </div>
          )}
          {productDemoManager.attached ? (
            <div className="surface field-note">
              <p>
                Saved demo availability:{" "}
                {productDemoManager.attached.availability}.
              </p>
              {productDemoManager.attached.availability === "ready" &&
                productDemoManager.attached.previewUrl && (
                  <a
                    href={productDemoManager.attached.previewUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View private demo preview
                  </a>
                )}
              <Button
                disabled={
                  demoNeedsReload ||
                  productDemoManager.saving ||
                  productDemoManager.uploading ||
                  productDemoManager.loadingSavedDemo ||
                  !!productDemoManager.savedDemoError
                }
                onClick={() => void detachProductDemo()}
              >
                Detach saved demo
              </Button>
            </div>
          ) : (
            !productDemoManager.loadingSavedDemo &&
            !productDemoManager.savedDemoError && (
              <p>No demo video is attached to this product.</p>
            )
          )}
          {!props.mediaUploadPort && (
            <p className="field-note">Creative uploads are unavailable.</p>
          )}
          <label>
            {productDemoManager.attached
              ? "Replace demo video"
              : "Choose demo video"}
            <input
              type="file"
              accept="video/mp4,video/quicktime"
              disabled={
                !props.mediaUploadPort ||
                productDemoManager.saving ||
                productDemoManager.uploading ||
                productDemoManager.loadingSavedDemo ||
                !!productDemoManager.savedDemoError
              }
              onChange={(event) => {
                const file = event.currentTarget.files?.[0] ?? null;
                event.currentTarget.value = "";
                const invalid =
                  file &&
                  (!["video/mp4", "video/quicktime"].includes(file.type) ||
                    file.size < 1 ||
                    file.size > 104_857_600);
                setProductDemoManager((current) =>
                  current
                    ? {
                        ...current,
                        file,
                        selectionInvalid: !!invalid,
                        asset: null,
                        error: invalid
                          ? `${file?.name}: choose an MP4 or MOV no larger than 100 MiB and 30 seconds.`
                          : "",
                      }
                    : current,
                );
              }}
            />
          </label>
          {productDemoManager.file && (
            <p role="status">
              {productDemoManager.file.name} ·{" "}
              {productDemoManager.asset
                ? "ready to attach"
                : "selected, not attached"}
            </p>
          )}
          {productDemoManager.uploading && (
            <p role="status">
              Uploading and checking demo video with Creative…
            </p>
          )}
          {productDemoManager.error && (
            <p role="alert">{productDemoManager.error}</p>
          )}
          {demoNeedsReload && (
            <div className="field-note">
              Reload to review the current product and saved demo. Your selected
              file and verified upload will stay here.
              <Button
                disabled={
                  productDemoManager.saving ||
                  productDemoManager.uploading ||
                  productDemoManager.loadingSavedDemo ||
                  state.loading
                }
                onClick={() => void reloadProductDemoForRebase()}
              >
                Reload current version
              </Button>
            </div>
          )}
          <div className="modal-actions">
            <Button
              disabled={
                productDemoManager.saving || productDemoManager.uploading
              }
              onClick={closeProductDemoManager}
            >
              Close
            </Button>
            <Button
              className="dark"
              disabled={
                productDemoManager.saving ||
                productDemoManager.uploading ||
                productDemoManager.loadingSavedDemo ||
                !!productDemoManager.savedDemoError ||
                !props.mediaUploadPort ||
                !productDemoManager.file ||
                productDemoManager.selectionInvalid ||
                demoNeedsReload
              }
              onClick={() => void saveProductDemo()}
            >
              {productDemoManager.saving
                ? "Saving demo…"
                : productDemoManager.error && !state.conflicted
                  ? "Retry upload or attach"
                  : productDemoManager.attached
                    ? "Replace demo"
                    : "Attach demo"}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
