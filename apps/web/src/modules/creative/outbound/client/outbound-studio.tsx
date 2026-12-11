"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, PageHeader } from "@/components/fastlane/ui";
import {
  useWorkspace,
  useWorkspaceApi,
} from "@/modules/creative/client/workspace-client";
import type {
  Acceptance,
  Brief,
  Context,
  Draft,
  Fact,
  Finding,
  Mode,
  Prospect,
  Resolution,
  Slot,
  TextRevision,
  ValidationIdentity,
  ValidationResult,
} from "../domain/model";
import styles from "./outbound.module.css";

const API = "/api/workspaces/:workspaceId/creative/outbound";
const slotsByMode: Record<Mode, readonly Slot[]> = {
  connection_request: ["note"],
  existing_connection: ["initial", "follow_up_1", "follow_up_2"],
};
const labels: Record<Slot, string> = {
  note: "Connection note",
  initial: "Initial message",
  follow_up_1: "Follow up 1",
  follow_up_2: "Follow up 2",
};
const jobPollIntervalMs = 1_500;
const jobDeadlineGraceMs = 5_000;
const jobPollFallbackMs = 120_000;
const key = () => crypto.randomUUID();
const isCurrent = (api: ReturnType<typeof useWorkspaceApi>) =>
  api.isCurrent?.() === true;
const errorText = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "The request could not be completed.";
const contextReviewIsCurrent = (
  value: Context,
  currentValidatorVersion: string | undefined,
) =>
  Boolean(
    currentValidatorVersion &&
      value.reviewerVersion === currentValidatorVersion,
  );
const sameValidationIdentity = (
  left: ValidationIdentity | null | undefined,
  right: ValidationIdentity | null | undefined,
) =>
  Boolean(
    left &&
      right &&
      left.workspaceId === right.workspaceId &&
      left.draftId === right.draftId &&
      left.slot === right.slot &&
      left.textRevisionId === right.textRevisionId &&
      left.contextId === right.contextId &&
      left.contextReviewVersion === right.contextReviewVersion &&
      left.validatorVersion === right.validatorVersion &&
      left.precedingRevisionIds.length === right.precedingRevisionIds.length &&
      left.precedingRevisionIds.every(
        (id, index) => id === right.precedingRevisionIds[index],
      ),
  );
const count = (value: string) => [...value.replace(/\r\n?/g, "\n")].length;
const omitBlankOptionalFactFields = (facts: readonly Fact[]) =>
  facts.map((fact) => {
    const normalized = { ...fact };
    for (const field of ["attribute", "sourceLabel", "sourceUrl"] as const) {
      const value = normalized[field];
      if (value !== undefined && value.trim() === "") delete normalized[field];
    }
    return normalized;
  });
const optionalText = (value: string | undefined) =>
  value?.trim() ? value : undefined;

type Resource<T> = {
  id: string;
  version: number;
  revisionId: string;
  snapshot: T;
};
type CursorPage<T> = { items: T[]; nextCursor: string | null };
type Capabilities = {
  generationEnabled: boolean;
  reviewEnabled: boolean;
  missing: string[];
  validatorVersion: string;
};
type DraftLoad = {
  draft: Draft;
  context: Context & { reviewFindings?: readonly Finding[] };
  eligibility: Partial<
    Record<
      Slot,
      {
        eligible: boolean;
        canAcceptWithAcknowledgements?: boolean;
        reasons: string[];
      }
    >
  >;
};
type HistoryItem =
  | {
      kind: "text_revision";
      id: string;
      createdAt: string;
      value: TextRevision & { provenance: string };
    }
  | {
      kind: "acceptance";
      id: string;
      createdAt: string;
      value: Acceptance & { active: boolean; invalidatedAt: string | null };
    };
type JobAdmission = {
  jobId?: string;
  id?: string;
  job?: { id: string };
  validationId?: string;
  state?: string;
  cycle?: number;
  reused?: boolean;
  result?: ValidationResult;
};
type ValidationStatus = {
  id: string;
  kind: "validation";
  status: string;
  identity: ValidationIdentity;
  result: ValidationResult | null;
};
type ContextReviewStatus = {
  id: string;
  kind: "context_review";
  status: string;
  identity: { contextId: string; digest: string; reviewerVersion: string };
  context: Context;
};
type JobStatus = {
  id: string;
  kind: "generation" | "context_review" | "validation";
  draftId: string | null;
  requestId: string;
  state: string;
  attemptCount?: number;
  cycle?: number;
  deadline?: string;
  availableAt?: string;
};
type PendingQuote = {
  operation: "whole_set" | "slot";
  slot?: Slot;
  token: string;
  amount: string;
  expiresAt: string;
};
type ExportArtifact = {
  identityKey: string;
  text: string;
  copied: boolean;
  clipboardUnavailable: boolean;
};
export function OutboundStudio({
  path,
  notify,
}: {
  path: string;
  notify: (message: string) => void;
}) {
  const api = useWorkspaceApi();
  const workspace = useWorkspace();
  const router = useRouter();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const resumableContextId = searchParams.get("contextId");
  const resumableJobId = searchParams.get("jobId");
  const draftId = path.split("/")[3] || null;
  const validationScope = JSON.stringify([
    workspace.id,
    workspace.actorId,
    workspace.generation,
    draftId,
  ]);
  const listRequestNumber = useRef(0);
  const draftRequestNumber = useRef(0);
  const formRequestNumber = useRef(0);
  const mounted = useRef(true);
  const activeJob = useRef<{
    id: string;
    session: number;
    routeScope: string;
  } | null>(null);
  const jobSession = useRef(0);
  const autoResumedJobId = useRef<string | null>(null);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [briefs, setBriefs] = useState<Resource<Brief>[]>([]);
  const [prospects, setProspects] = useState<Resource<Prospect>[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [briefCursor, setBriefCursor] = useState<string | null>(null);
  const [prospectCursor, setProspectCursor] = useState<string | null>(null);
  const [draftCursor, setDraftCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [contextLoadError, setContextLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [context, setContext] = useState<Context | null>(null);
  const [draftMode, setDraftMode] = useState<Mode>("existing_connection");
  const [selectedBrief, setSelectedBrief] = useState<Resource<Brief> | null>(
    null,
  );
  const [selectedProspect, setSelectedProspect] =
    useState<Resource<Prospect> | null>(null);
  const [briefForm, setBriefForm] = useState<Brief>({
    sender: "",
    offer: "",
    audience: "",
    cta: "",
    tone: "concise, professional, conversational",
    language: "en",
    facts: [],
  });
  const [prospectForm, setProspectForm] = useState<Prospect>({
    name: "",
    role: "",
    company: "",
    facts: [],
  });
  const [briefDirty, setBriefDirty] = useState(false);
  const [prospectDirty, setProspectDirty] = useState(false);
  const [draftLoad, setDraftLoad] = useState<DraftLoad | null>(null);
  const [draftLoadError, setDraftLoadError] = useState("");
  const [messageText, setMessageText] = useState<Partial<Record<Slot, string>>>(
    {},
  );
  // Keep a synchronous view for requests that finish after a user has typed
  // again. A response must never replace newer editor input.
  const messageTextRef = useRef(messageText);
  messageTextRef.current = messageText;
  const draftLoadRef = useRef(draftLoad);
  draftLoadRef.current = draftLoad;
  const [serverVersionText, setServerVersionText] = useState<
    Partial<Record<Slot, string>>
  >({});
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [validationTarget, setValidationTarget] = useState<{
    identity: ValidationIdentity;
    scope: string;
  } | null>(null);
  const [validationId, setValidationId] = useState<string | null>(null);
  const [validationStatus, setValidationStatus] = useState<string | null>(null);
  const [validationCycle, setValidationCycle] = useState(1);
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [jobState, setJobState] = useState<JobStatus | null>(null);
  const [jobTimedOut, setJobTimedOut] = useState(false);
  const [quote, setQuote] = useState<PendingQuote | null>(null);
  const [alternativeBriefId, setAlternativeBriefId] = useState("");
  const [alternativeProspectId, setAlternativeProspectId] = useState("");
  const [resolutionChoices, setResolutionChoices] = useState<
    Record<string, string>
  >({});
  const [replacementText, setReplacementText] = useState<
    Record<string, string>
  >({});
  const [exportScope, setExportScope] = useState<
    "selected_note" | "step" | "sequence"
  >("sequence");
  const [exportSlot, setExportSlot] = useState<Slot>("initial");
  const [exportArtifact, setExportArtifact] = useState<ExportArtifact | null>(
    null,
  );
  const observedSearch = useRef(search);
  const searchRef = useRef(search);
  if (observedSearch.current !== search) {
    observedSearch.current = search;
    searchRef.current = search;
  }
  const routeScope = JSON.stringify([
    path,
    workspace.status,
    workspace.actorId,
    workspace.id,
    workspace.generation,
  ]);
  const routeScopeRef = useRef(routeScope);
  routeScopeRef.current = routeScope;
  const exportIdentityKey = JSON.stringify({
    routeScope,
    search,
    draftId: draftLoad?.draft.id ?? null,
    draftVersion: draftLoad?.draft.version ?? null,
    draftContextId: draftLoad?.draft.contextId ?? null,
    selectedRevisions: Object.entries(draftLoad?.draft.selected ?? {}).map(
      ([slot, revision]) => [slot, revision?.id ?? null],
    ),
    draftContext: draftLoad?.context
      ? [
          draftLoad.context.id,
          draftLoad.context.reviewVersion,
          draftLoad.context.reviewerVersion,
          draftLoad.context.confirmedReviewVersion,
        ]
      : null,
    currentContext: context
      ? [
          context.id,
          context.reviewVersion,
          context.reviewerVersion,
          context.confirmedReviewVersion,
        ]
      : null,
    localText: messageText,
    validatorVersion: capabilities?.validatorVersion ?? null,
    exportScope,
    exportSlot,
  });
  const currentExportIdentity = useRef(exportIdentityKey);
  currentExportIdentity.current = exportIdentityKey;
  const visibleExportArtifact =
    exportArtifact?.identityKey === exportIdentityKey ? exportArtifact : null;
  useEffect(() => {
    setExportArtifact((current) =>
      current?.identityKey === exportIdentityKey ? current : null,
    );
  }, [exportIdentityKey]);

  const fresh = useCallback(() => mounted.current && isCurrent(api), [api]);
  const hasPendingJob = Boolean(
    resumableJobId ||
      (jobState &&
        !["succeeded", "blocked", "failed", "cancelled"].includes(
          jobState.state,
        )),
  );
  const blockNewJob = () => {
    if (!hasPendingJob) return false;
    setError(
      "Check the current job status before starting another job for this draft.",
    );
    return true;
  };
  const get = useCallback(
    <T,>(pathValue: string) =>
      api.request<T>(`${API}${pathValue}`, undefined, {
        refreshOnNotFound: false,
      }),
    [api],
  );
  const post = useCallback(
    <T,>(pathValue: string, body: unknown, method = "POST") =>
      api.request<T>(`${API}${pathValue}`, {
        method,
        body: JSON.stringify(body),
      }),
    [api],
  );
  const resolveContextReviewOwner = useCallback(
    async (
      job: JobStatus,
      expectedContextId: string | undefined,
      sessionIsCurrent: () => boolean,
    ) => {
      if (job.kind !== "context_review" || job.draftId !== null)
        throw new Error("This saved job does not belong to the open context.");
      const review = await get<ContextReviewStatus>(
        `/validations/${encodeURIComponent(job.requestId)}`,
      );
      if (!sessionIsCurrent()) return null;
      const contextId = expectedContextId ?? review.identity.contextId;
      const routeContextId = expectedContextId ?? resumableContextId;
      if (
        review.id !== job.requestId ||
        review.kind !== "context_review" ||
        review.identity.contextId !== contextId ||
        review.context.id !== contextId ||
        review.context.workspaceId !== workspace.id ||
        (draftId
          ? !draftLoad ||
            review.context.prospectId !== draftLoad.draft.prospectId
          : !routeContextId || routeContextId !== contextId)
      )
        throw new Error("This saved job does not belong to the open context.");
      return review.context;
    },
    [draftId, draftLoad, get, resumableContextId, workspace.id],
  );
  const writeSearchParam = useCallback(
    (name: string, value: string | null) => {
      const next = new URLSearchParams(searchRef.current);
      if (value) next.set(name, value);
      else next.delete(name);
      const query = next.toString();
      searchRef.current = query;
      router.replace(query ? `${path}?${query}` : path, { scroll: false });
    },
    [path, router],
  );
  const setContextPointer = useCallback(
    (contextId: string | null) => {
      writeSearchParam("contextId", contextId);
    },
    [writeSearchParam],
  );
  const setJobPointer = useCallback(
    (jobId: string | null) => {
      writeSearchParam("jobId", jobId);
    },
    [writeSearchParam],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!resumableContextId) {
      setContext(null);
      return () => {
        active = false;
      };
    }
    get<Context>(`/contexts/${encodeURIComponent(resumableContextId)}`)
      .then((loaded) => {
        if (active && fresh() && loaded.id === resumableContextId) {
          setContext(loaded);
          setContextLoadError("");
        }
      })
      .catch((cause) => {
        if (!active || !fresh()) return;
        const status =
          cause && typeof cause === "object" && "status" in cause
            ? (cause as { status?: unknown }).status
            : undefined;
        if (status === 404) {
          setContext(null);
          setContextPointer(null);
          setContextLoadError(
            "This saved context is unavailable in the current workspace.",
          );
        } else setContextLoadError(errorText(cause));
      });
    return () => {
      active = false;
    };
  }, [fresh, get, resumableContextId, setContextPointer]);

  const loadLists = useCallback(
    async (append = false) => {
      const requestId = ++listRequestNumber.current;
      setError("");
      setBusy(true);
      try {
        const queries = ["briefs", "prospects", "drafts"] as const;
        const [briefPage, prospectPage, draftPage] = await Promise.all(
          queries.map((name) => {
            const cursor = append
              ? name === "briefs"
                ? briefCursor
                : name === "prospects"
                  ? prospectCursor
                  : draftCursor
              : null;
            const query = new URLSearchParams({ limit: "20" });
            if (cursor) query.set("cursor", cursor);
            return get<CursorPage<unknown>>(`/${name}?${query.toString()}`);
          }),
        );
        if (requestId !== listRequestNumber.current || !fresh()) return;
        setBriefs((items) =>
          append
            ? [...items, ...(briefPage.items as Resource<Brief>[])]
            : (briefPage.items as Resource<Brief>[]),
        );
        setProspects((items) =>
          append
            ? [...items, ...(prospectPage.items as Resource<Prospect>[])]
            : (prospectPage.items as Resource<Prospect>[]),
        );
        setDrafts((items) =>
          append
            ? [...items, ...(draftPage.items as Draft[])]
            : (draftPage.items as Draft[]),
        );
        setBriefCursor(briefPage.nextCursor);
        setProspectCursor(prospectPage.nextCursor);
        setDraftCursor(draftPage.nextCursor);
      } catch (cause) {
        if (requestId === listRequestNumber.current && fresh())
          setError(errorText(cause));
      } finally {
        if (requestId === listRequestNumber.current && fresh()) setBusy(false);
      }
    },
    [briefCursor, draftCursor, fresh, get, prospectCursor],
  );

  useEffect(() => {
    const requestId = ++listRequestNumber.current;
    let active = true;
    setError("");
    Promise.all([
      get<Capabilities>("/capabilities"),
      get<CursorPage<Resource<Brief>>>("/briefs?limit=20"),
      get<CursorPage<Resource<Prospect>>>("/prospects?limit=20"),
      get<CursorPage<Draft>>("/drafts?limit=20"),
    ])
      .then(([caps, briefPage, prospectPage, draftPage]) => {
        if (!active || requestId !== listRequestNumber.current || !fresh())
          return;
        setCapabilities(caps);
        setBriefs(briefPage.items);
        setProspects(prospectPage.items);
        setDrafts(draftPage.items);
        setBriefCursor(briefPage.nextCursor);
        setProspectCursor(prospectPage.nextCursor);
        setDraftCursor(draftPage.nextCursor);
      })
      .catch((cause) => {
        if (active && requestId === listRequestNumber.current && fresh())
          setError(errorText(cause));
      })
      .finally(() => {
        if (active && requestId === listRequestNumber.current && fresh())
          setBusy(false);
      });
    setBusy(true);
    return () => {
      active = false;
      if (requestId === listRequestNumber.current)
        listRequestNumber.current += 1;
    };
  }, [fresh, get]);

  useEffect(() => {
    if (!draftId) {
      setDraftLoad(null);
      setDraftLoadError("");
      setHistory([]);
      setMessageText({});
      return;
    }
    const requestId = ++draftRequestNumber.current;
    let active = true;
    setDraftLoadError("");
    setBusy(true);
    Promise.all([
      get<DraftLoad>(`/drafts/${draftId}`),
      get<CursorPage<HistoryItem>>(`/drafts/${draftId}/history?limit=30`),
    ])
      .then(([loaded, page]) => {
        if (!active || requestId !== draftRequestNumber.current || !fresh())
          return;
        setDraftLoad(loaded);
        setHistory(page.items);
        setHistoryCursor(page.nextCursor);
        setMessageText(
          Object.fromEntries(
            Object.entries(loaded.draft.selected).map(([slot, revision]) => [
              slot,
              revision?.text ?? "",
            ]),
          ),
        );
        setExportScope(
          loaded.draft.mode === "connection_request"
            ? "selected_note"
            : "sequence",
        );
        setValidation(null);
        setValidationTarget(null);
        setValidationId(null);
        setValidationStatus(null);
        setValidationCycle(1);
        setAcknowledged([]);
        setDraftLoadError("");
        setError("");
      })
      .catch((cause) => {
        if (active && requestId === draftRequestNumber.current && fresh()) {
          setDraftLoadError(errorText(cause));
          setError(errorText(cause));
        }
      })
      .finally(() => {
        if (active && requestId === draftRequestNumber.current && fresh())
          setBusy(false);
      });
    return () => {
      active = false;
      if (requestId === draftRequestNumber.current)
        draftRequestNumber.current += 1;
    };
  }, [draftId, fresh, get]);

  const unsaved =
    Boolean(
      draftLoad &&
        slotsByMode[draftLoad.draft.mode].some(
          (slot) =>
            (messageText[slot] ?? "") !==
            (draftLoad.draft.selected[slot]?.text ?? ""),
        ),
    ) ||
    briefDirty ||
    prospectDirty;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const guardLink = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLAnchorElement>("a[href]");
      if (
        !anchor ||
        anchor.target === "_blank" ||
        anchor.hasAttribute("download")
      )
        return;
      const destination = new URL(anchor.href, window.location.href);
      if (destination.origin !== window.location.origin) return;
      event.preventDefault();
      if (window.confirm("You have unsaved changes. Leave without saving?"))
        router.push(
          `${destination.pathname}${destination.search}${destination.hash}`,
        );
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", guardLink, true);
    };
  }, [router, unsaved]);
  const navigate = (href: string) => {
    if (
      unsaved &&
      !window.confirm("You have unsaved changes. Leave without saving?")
    )
      return;
    router.push(href);
  };

  const saveBrief = async () => {
    const requestId = ++formRequestNumber.current;
    setBusy(true);
    setError("");
    try {
      const snapshot = {
        ...briefForm,
        facts: omitBlankOptionalFactFields(briefForm.facts),
      };
      const saved = selectedBrief
        ? await post<Resource<Brief>>(
            `/briefs/${selectedBrief.id}`,
            { expectedVersion: selectedBrief.version, snapshot },
            "PATCH",
          )
        : await post<Resource<Brief>>("/briefs", {
            requestKey: key(),
            snapshot,
          });
      if (requestId !== formRequestNumber.current || !fresh()) return;
      const resource = saved as Resource<Brief>;
      setSelectedBrief(resource);
      setBriefs((items) => [
        resource,
        ...items.filter((item) => item.id !== resource.id),
      ]);
      setBriefDirty(false);
      setNotice("Brief saved.");
      notify("Brief saved.");
    } catch (cause) {
      if (requestId === formRequestNumber.current && fresh())
        setError(errorText(cause));
    } finally {
      if (requestId === formRequestNumber.current && fresh()) setBusy(false);
    }
  };
  const saveProspect = async () => {
    const requestId = ++formRequestNumber.current;
    setBusy(true);
    setError("");
    try {
      const snapshot = {
        ...prospectForm,
        profileUrl: optionalText(prospectForm.profileUrl),
        facts: omitBlankOptionalFactFields(prospectForm.facts),
      };
      const saved = selectedProspect
        ? await post<Resource<Prospect>>(
            `/prospects/${selectedProspect.id}`,
            {
              expectedVersion: selectedProspect.version,
              snapshot,
            },
            "PATCH",
          )
        : await post<Resource<Prospect>>("/prospects", {
            requestKey: key(),
            snapshot,
          });
      if (requestId !== formRequestNumber.current || !fresh()) return;
      const resource = saved as Resource<Prospect>;
      setSelectedProspect(resource);
      setProspects((items) => [
        resource,
        ...items.filter((item) => item.id !== resource.id),
      ]);
      setProspectDirty(false);
      setNotice("Prospect saved.");
      notify("Prospect saved.");
    } catch (cause) {
      if (requestId === formRequestNumber.current && fresh())
        setError(errorText(cause));
    } finally {
      if (requestId === formRequestNumber.current && fresh()) setBusy(false);
    }
  };

  const deleteProspect = async () => {
    if (
      !selectedProspect ||
      !window.confirm(
        "Delete this prospect and its outbound contexts and drafts?",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await post(
        `/prospects/${selectedProspect.id}`,
        { expectedVersion: selectedProspect.version },
        "DELETE",
      );
      setProspects((items) =>
        items.filter((item) => item.id !== selectedProspect.id),
      );
      setSelectedProspect(null);
      setProspectForm({ name: "", role: "", company: "", facts: [] });
      setContext(null);
      setProspectDirty(false);
      setNotice("Prospect and associated outbound content deleted.");
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const pollJob = useCallback(
    async (
      jobId: string,
      done: (job: JobStatus, sessionIsCurrent: () => boolean) => Promise<void>,
      session: number,
      expectedContextId?: string,
    ) => {
      const startedAt = Date.now();
      let stopAt = startedAt + jobPollFallbackMs + jobDeadlineGraceMs;
      let checkedOwner = false;
      const sessionIsCurrent = () =>
        fresh() &&
        activeJob.current?.id === jobId &&
        activeJob.current.session === session &&
        activeJob.current.routeScope === routeScopeRef.current;
      setJobTimedOut(false);
      while (sessionIsCurrent()) {
        const next = await get<JobStatus>(`/jobs/${encodeURIComponent(jobId)}`);
        if (!sessionIsCurrent()) return false;
        if (next.id !== jobId)
          throw new Error("The saved job status did not match this request.");
        if (!checkedOwner) {
          if (next.kind === "context_review") {
            const ownerContext = await resolveContextReviewOwner(
              next,
              expectedContextId,
              sessionIsCurrent,
            );
            if (!sessionIsCurrent()) return false;
            if (!ownerContext)
              throw new Error(
                "This saved job does not belong to the open context.",
              );
          } else {
            if (!draftId || next.draftId !== draftId)
              throw new Error(
                "This saved job does not belong to the open draft.",
              );
          }
          checkedOwner = true;
          const serverDeadline = next.deadline
            ? Date.parse(next.deadline)
            : NaN;
          if (Number.isFinite(serverDeadline))
            stopAt = Math.min(
              startedAt + jobPollFallbackMs + jobDeadlineGraceMs,
              serverDeadline + jobDeadlineGraceMs,
            );
        }
        if (!sessionIsCurrent()) return false;
        setJobState(next);
        if (
          ["succeeded", "blocked", "failed", "cancelled"].includes(next.state)
        ) {
          await done(next, sessionIsCurrent);
          if (!sessionIsCurrent()) return false;
          if (sessionIsCurrent()) {
            setJobPointer(null);
            setJobTimedOut(false);
          }
          return true;
        }
        const remainingMs = stopAt - Date.now();
        if (remainingMs <= 0) {
          if (sessionIsCurrent()) setJobTimedOut(true);
          return false;
        }
        await new Promise((resolve) =>
          window.setTimeout(resolve, Math.min(jobPollIntervalMs, remainingMs)),
        );
      }
      return false;
    },
    [draftId, fresh, get, resolveContextReviewOwner, setJobPointer],
  );
  const trackJob = useCallback(
    async (
      jobId: string,
      done: (job: JobStatus, sessionIsCurrent: () => boolean) => Promise<void>,
      expectedContextId?: string,
      onSessionStart?: (sessionIsCurrent: () => boolean) => void,
    ) => {
      if (activeJob.current) {
        onSessionStart?.(() => false);
        return false;
      }
      const session = ++jobSession.current;
      const routeScope = routeScopeRef.current;
      const sessionIsCurrent = () =>
        fresh() &&
        jobSession.current === session &&
        routeScopeRef.current === routeScope;
      activeJob.current = {
        id: jobId,
        session,
        routeScope,
      };
      onSessionStart?.(sessionIsCurrent);
      autoResumedJobId.current = jobId;
      setJobPointer(jobId);
      try {
        return await pollJob(jobId, done, session, expectedContextId);
      } finally {
        if (activeJob.current?.session === session) activeJob.current = null;
      }
    },
    [fresh, pollJob, setJobPointer],
  );

  const reviewContext = async (target: Context) => {
    if (blockNewJob()) return;
    if (!capabilities?.reviewEnabled) {
      setError(
        "Context review is unavailable. Saved inputs are still available.",
      );
      return;
    }
    setBusy(true);
    setError("");
    let jobSessionIsCurrent = () => true;
    try {
      const admission = await post<JobAdmission>(
        `/contexts/${target.id}/reviews`,
        { expectedReviewVersion: target.reviewVersion },
      );
      const jobId = admission.job?.id ?? admission.jobId ?? admission.id;
      if (!jobId) throw new Error("Review request did not return a job ID.");
      const completed = await trackJob(
        jobId,
        async (_job, sessionIsCurrent) => {
          const latest = await get<Context>(`/contexts/${target.id}`);
          if (!sessionIsCurrent() || !fresh() || latest.id !== target.id)
            return;
          setContext(latest);
          setContextPointer(latest.id);
          setNotice(
            latest.status === "clear"
              ? "Context review is clear. Confirm it to continue."
              : `Context review: ${latest.status}.`,
          );
        },
        target.id,
        (isCurrent) => {
          jobSessionIsCurrent = isCurrent;
        },
      );
      if (!completed) return;
    } catch (cause) {
      if (fresh() && jobSessionIsCurrent()) setError(errorText(cause));
    } finally {
      if (fresh() && jobSessionIsCurrent()) setBusy(false);
    }
  };

  const captureContext = async () => {
    if (!selectedBrief || !selectedProspect || briefDirty || prospectDirty) {
      setError("Save both the brief and prospect before capturing context.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const captured = await post<Context>("/contexts", {
        requestKey: key(),
        briefRevisionId: selectedBrief.revisionId,
        prospectRevisionId: selectedProspect.revisionId,
      });
      setContext(captured);
      setContextLoadError("");
      setContextPointer(captured.id);
      if (captured.status === "blocked" || captured.status === "incomplete")
        setNotice(
          "Review the context conflicts below before requesting semantic review.",
        );
      else await reviewContext(captured);
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const captureAlternativeContext = async () => {
    const briefResource = briefs.find((item) => item.id === alternativeBriefId);
    if (!draftLoad || !briefResource) {
      setError("Choose a saved brief and prospect for the new context.");
      return;
    }
    const prospectId = alternativeProspectId || draftLoad.draft.prospectId;
    if (prospectId !== draftLoad.draft.prospectId) {
      setError("A draft can only adopt context for its original prospect.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const prospectResource = await get<Resource<Prospect>>(
        `/prospects/${encodeURIComponent(prospectId)}`,
      );
      if (!fresh()) return;
      if (prospectResource.id !== prospectId)
        throw new Error("The draft's original prospect could not be loaded.");
      const captured = await post<Context>("/contexts", {
        requestKey: key(),
        briefRevisionId: briefResource.revisionId,
        prospectRevisionId: prospectResource.revisionId,
      });
      setContext(captured);
      setContextLoadError("");
      setContextPointer(captured.id);
      if (captured.status !== "blocked" && captured.status !== "incomplete")
        await reviewContext(captured);
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const adoptConfirmedContext = async () => {
    if (
      !draftLoad ||
      !context ||
      context.id === draftLoad.draft.contextId ||
      !context.confirmedReviewVersion ||
      context.status !== "clear" ||
      context.confirmedReviewVersion !== context.reviewVersion ||
      !contextReviewIsCurrent(context, capabilities?.validatorVersion) ||
      context.reviewFindings?.some((finding) => finding.severity === "blocking")
    )
      return;
    setBusy(true);
    setError("");
    try {
      await post(
        `/drafts/${draftLoad.draft.id}/context`,
        {
          expectedVersion: draftLoad.draft.version,
          contextId: context.id,
          confirmedReviewVersion: context.confirmedReviewVersion,
        },
        "PATCH",
      );
      setQuote(null);
      await reloadDraft();
      setContext(null);
      setContextPointer(null);
      setNotice(
        "Confirmed context adopted. Review the current message chain again.",
      );
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const resolveContext = async () => {
    if (!context) return;
    const resolutions: Resolution[] = context.conflicts.map((conflict) => {
      const choice = resolutionChoices[conflict.id] ?? "";
      if (choice === "exclude_all")
        return { conflictId: conflict.id, choice: "exclude_all" };
      if (choice === "replace") {
        const original = context.facts.find((fact) =>
          conflict.factIds.includes(fact.id),
        );
        return {
          conflictId: conflict.id,
          choice: "replace",
          replacement: {
            id: key(),
            subject: original?.subject ?? "Context",
            attribute: original?.attribute,
            text: replacementText[conflict.id] ?? "",
            classification: "confirmed",
          },
        };
      }
      return {
        conflictId: conflict.id,
        choice: "select",
        selectedFactId: choice,
      };
    });
    if (
      resolutions.some(
        (resolution) =>
          resolution.choice === "select" && !resolution.selectedFactId,
      ) ||
      resolutions.some(
        (resolution) =>
          resolution.choice === "replace" &&
          !resolution.replacement.text.trim(),
      )
    ) {
      setError(
        "Resolve every conflict with a selected statement, exclusion, or clarification.",
      );
      return;
    }
    setBusy(true);
    setError("");
    try {
      const resolved = await post<Context>(
        `/contexts/${context.id}/resolutions`,
        {
          requestKey: key(),
          expectedReviewVersion: context.reviewVersion,
          resolutions,
        },
      );
      setContext(resolved);
      setContextPointer(resolved.id);
      setResolutionChoices({});
      setReplacementText({});
      if (resolved.status !== "blocked" && resolved.status !== "incomplete")
        await reviewContext(resolved);
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const confirmContext = async () => {
    if (
      context?.status !== "clear" ||
      !contextReviewIsCurrent(context, capabilities?.validatorVersion) ||
      context.reviewFindings?.some((finding) => finding.severity === "blocking")
    )
      return;
    setBusy(true);
    setError("");
    try {
      const saved = await post<Context>(
        `/contexts/${context.id}/confirmations`,
        { expectedReviewVersion: context.reviewVersion },
      );
      setContext(saved);
      setContextPointer(saved.id);
      setNotice("Context confirmed.");
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const createDraft = async () => {
    if (
      !context ||
      context.confirmedReviewVersion !== context.reviewVersion ||
      !context.confirmedReviewVersion ||
      context.status !== "clear" ||
      !contextReviewIsCurrent(context, capabilities?.validatorVersion) ||
      context.reviewFindings?.some((finding) => finding.severity === "blocking")
    )
      return;
    setBusy(true);
    setError("");
    try {
      const created = await post<Draft>("/drafts", {
        requestKey: key(),
        prospectId: context.prospectId,
        contextId: context.id,
        confirmedReviewVersion: context.confirmedReviewVersion,
        mode: draftMode,
      });
      router.push(`/studio/outbound/${created.id}`);
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const reloadDraft = useCallback(
    async (
      options: {
        discardDirty?: boolean;
        savedSlot?: Slot;
        savedText?: string;
        sessionIsCurrent?: () => boolean;
      } = {},
    ) => {
      if (!draftId) return;
      const requestId = ++draftRequestNumber.current;
      const [loaded, page] = await Promise.all([
        get<DraftLoad>(`/drafts/${draftId}`),
        get<CursorPage<HistoryItem>>(`/drafts/${draftId}/history?limit=30`),
      ]);
      if (
        requestId !== draftRequestNumber.current ||
        !fresh() ||
        options.sessionIsCurrent?.() === false
      )
        return;
      const previousDraft = draftLoadRef.current;
      const currentText = messageTextRef.current;
      const mergedText = Object.fromEntries(
        slotsByMode[loaded.draft.mode].map((typedSlot) => {
          const revision = loaded.draft.selected[typedSlot];
          const current = currentText[typedSlot] ?? "";
          const previousSaved =
            previousDraft?.draft.selected[typedSlot]?.text ?? "";
          const submittedAndUnchanged =
            options.savedSlot === typedSlot && current === options.savedText;
          const preserveLocal =
            !options.discardDirty &&
            !submittedAndUnchanged &&
            previousDraft !== null &&
            current !== previousSaved;
          return [typedSlot, preserveLocal ? current : (revision?.text ?? "")];
        }),
      ) as Partial<Record<Slot, string>>;
      setDraftLoad(loaded);
      draftLoadRef.current = loaded;
      setHistory(page.items);
      setHistoryCursor(page.nextCursor);
      messageTextRef.current = mergedText;
      setMessageText(mergedText);
      setServerVersionText({});
      setValidation(null);
      setValidationTarget(null);
      setValidationId(null);
      setValidationStatus(null);
      setValidationCycle(1);
      setAcknowledged([]);
    },
    [draftId, fresh, get],
  );

  const reloadCurrentPreservingText = async () => {
    if (!draftId) return;
    setBusy(true);
    try {
      const [latest, page] = await Promise.all([
        get<DraftLoad>(`/drafts/${draftId}`),
        get<CursorPage<HistoryItem>>(`/drafts/${draftId}/history?limit=30`),
      ]);
      if (!fresh()) return;
      setServerVersionText(
        Object.fromEntries(
          Object.entries(latest.draft.selected).map(([slot, revision]) => [
            slot,
            revision?.text ?? "",
          ]),
        ),
      );
      setDraftLoad(latest);
      draftLoadRef.current = latest;
      setHistory(page.items);
      setHistoryCursor(page.nextCursor);
      setValidation(null);
      setValidationTarget(null);
      setValidationId(null);
      setValidationStatus(null);
      setValidationCycle(1);
      setAcknowledged([]);
      setNotice(
        "Loaded the current saved version. Your local text is unchanged; compare and reconcile it before saving.",
      );
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const refreshEligibility = async (sessionIsCurrent?: () => boolean) => {
    if (!draftId) return;
    const latest = await get<DraftLoad>(`/drafts/${draftId}`);
    if (fresh() && sessionIsCurrent?.() !== false) {
      setDraftLoad(latest);
      draftLoadRef.current = latest;
    }
  };

  const saveText = async (slot: Slot) => {
    if (!draftLoad) return;
    const submittedText = messageTextRef.current[slot] ?? "";
    setBusy(true);
    setError("");
    try {
      await post(`/drafts/${draftLoad.draft.id}/slots/${slot}/revisions`, {
        expectedVersion: draftLoad.draft.version,
        candidateId: draftLoad.draft.selected[slot]?.candidateId,
        text: submittedText,
      });
      setQuote(null);
      await reloadDraft({ savedSlot: slot, savedText: submittedText });
      if (messageTextRef.current[slot] === submittedText)
        setNotice("Revision saved.");
      else
        setNotice(
          "Saved the submitted revision. Newer text remains in the editor; save it when ready.",
        );
    } catch (cause) {
      if (fresh()) {
        setError(
          `${errorText(cause)} Your text is still in this editor. Load the current saved version to reconcile.`,
        );
        setServerVersionText({});
      }
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const selectRevision = async (slot: Slot, revisionId: string) => {
    if (!draftLoad) return;
    if (
      unsaved &&
      !window.confirm("Discard unsaved text and select this saved revision?")
    )
      return;
    setBusy(true);
    setError("");
    try {
      await post(`/drafts/${draftLoad.draft.id}/slots/${slot}/selection`, {
        expectedVersion: draftLoad.draft.version,
        revisionId,
      });
      setQuote(null);
      await reloadDraft({ discardDirty: true });
      setNotice("Saved revision selected.");
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const identityFor = useCallback(
    (slot: Slot): ValidationIdentity | null => {
      if (!draftLoad || !capabilities?.validatorVersion) return null;
      const selected = draftLoad.draft.selected[slot];
      if (!selected) return null;
      const modeSlots = slotsByMode[draftLoad.draft.mode];
      const index = modeSlots.indexOf(slot);
      const preceding = modeSlots
        .slice(0, index)
        .map((prior) => draftLoad.draft.selected[prior]?.id);
      if (preceding.some((id) => !id)) return null;
      return {
        workspaceId: draftLoad.draft.workspaceId,
        draftId: draftLoad.draft.id,
        slot,
        textRevisionId: selected.id,
        contextId: draftLoad.context.id,
        contextReviewVersion: draftLoad.context.reviewVersion,
        precedingRevisionIds: preceding as string[],
        validatorVersion: capabilities.validatorVersion,
      };
    },
    [capabilities?.validatorVersion, draftLoad],
  );

  const finishResumedJob = useCallback(
    async (job: JobStatus, sessionIsCurrent: () => boolean) => {
      if (job.kind === "generation") {
        await reloadDraft({ sessionIsCurrent });
        return;
      }
      if (job.kind === "context_review") {
        const ownerContext = await resolveContextReviewOwner(
          job,
          draftId ? undefined : (resumableContextId ?? undefined),
          sessionIsCurrent,
        );
        if (!sessionIsCurrent() || !ownerContext) return;
        const latest = await get<Context>(
          `/contexts/${encodeURIComponent(ownerContext.id)}`,
        );
        if (!sessionIsCurrent() || !fresh()) return;
        if (
          latest.id !== ownerContext.id ||
          latest.workspaceId !== workspace.id ||
          latest.prospectId !== ownerContext.prospectId
        )
          throw new Error("The saved review does not match this context.");
        setContext(latest);
        if (sessionIsCurrent()) setContextPointer(latest.id);
        setNotice(
          latest.status === "clear"
            ? "Context review is clear. Confirm it to continue."
            : `Context review: ${latest.status}.`,
        );
        return;
      }
      const status = await get<ValidationStatus>(
        `/validations/${encodeURIComponent(job.requestId)}`,
      );
      if (!sessionIsCurrent() || !fresh() || status.id !== job.requestId)
        return;
      const currentIdentity = identityFor(status.identity.slot);
      if (
        !currentIdentity ||
        !sameValidationIdentity(status.identity, currentIdentity)
      )
        throw new Error("The saved validation does not match this revision.");
      setValidationTarget({
        identity: currentIdentity,
        scope: validationScope,
      });
      setValidation(status.result);
      setValidationId(status.id);
      setValidationStatus(status.status);
      setValidationCycle(job.cycle ?? 1);
      setAcknowledged([]);
    },
    [
      fresh,
      get,
      identityFor,
      setContextPointer,
      reloadDraft,
      resolveContextReviewOwner,
      resumableContextId,
      validationScope,
      draftId,
      workspace.id,
    ],
  );

  useEffect(() => {
    const active = activeJob.current;
    if (!active) return;
    if (
      (resumableJobId && resumableJobId !== active.id) ||
      active.routeScope !== routeScope
    ) {
      activeJob.current = null;
      jobSession.current += 1;
      setJobTimedOut(false);
      setJobState(null);
    }
  }, [resumableJobId, routeScope]);

  useEffect(() => {
    if (!resumableJobId || autoResumedJobId.current === resumableJobId) return;
    if (activeJob.current?.id === resumableJobId) return;
    if (draftId && !draftLoad) return;
    if (!draftId && (!resumableContextId || context?.id !== resumableContextId))
      return;
    autoResumedJobId.current = resumableJobId;
    setBusy(true);
    setError("");
    let sessionIsCurrent = () => true;
    const resumeIsCurrent = () =>
      autoResumedJobId.current === resumableJobId && sessionIsCurrent();
    void trackJob(resumableJobId, finishResumedJob, undefined, (isCurrent) => {
      sessionIsCurrent = isCurrent;
    })
      .then((completed) => {
        if (!completed && resumeIsCurrent())
          setNotice("This job is still running. Check its status to continue.");
      })
      .catch((cause) => {
        if (!resumeIsCurrent()) return;
        setJobPointer(null);
        setError(errorText(cause));
      })
      .finally(() => {
        if (resumeIsCurrent()) setBusy(false);
      });
  }, [
    context?.id,
    draftId,
    draftLoad,
    finishResumedJob,
    resumableContextId,
    resumableJobId,
    setJobPointer,
    trackJob,
  ]);

  const checkJobStatus = async () => {
    const jobId = resumableJobId ?? jobState?.id;
    if (!jobId || activeJob.current) return;
    setBusy(true);
    setError("");
    let sessionIsCurrent = () => true;
    try {
      const completed = await trackJob(
        jobId,
        finishResumedJob,
        undefined,
        (isCurrent) => {
          sessionIsCurrent = isCurrent;
        },
      );
      if (
        !completed &&
        sessionIsCurrent() &&
        autoResumedJobId.current === jobId
      )
        setNotice("This job is still running. Check its status to continue.");
    } catch (cause) {
      if (sessionIsCurrent() && autoResumedJobId.current === jobId)
        setError(errorText(cause));
    } finally {
      if (sessionIsCurrent() && autoResumedJobId.current === jobId)
        setBusy(false);
    }
  };

  const validate = async (slot: Slot) => {
    if (blockNewJob()) return;
    const identity = identityFor(slot);
    if (!identity || !draftLoad) {
      setError(
        "Save this revision and select all preceding steps before reviewing.",
      );
      return;
    }
    setValidationTarget({ identity, scope: validationScope });
    setValidation(null);
    setValidationId(null);
    setValidationStatus(null);
    setValidationCycle(1);
    setAcknowledged([]);
    setBusy(true);
    setError("");
    let jobSessionIsCurrent = () => true;
    try {
      const admission = await post<JobAdmission>(
        `/drafts/${draftLoad.draft.id}/slots/${slot}/validations`,
        { identity },
      );
      if (!fresh()) return;
      if (admission.result) {
        setValidation(admission.result);
        setValidationId(admission.result.id);
        setValidationStatus(admission.result.status);
        setValidationCycle(admission.cycle ?? 1);
        await refreshEligibility();
        return;
      }
      const jobId = admission.job?.id ?? admission.jobId ?? admission.id;
      const validationKey = admission.validationId;
      if (!jobId)
        throw new Error("Validation request did not return a job ID.");
      const completed = await trackJob(
        jobId,
        async (_job, sessionIsCurrent) => {
          if (!validationKey)
            throw new Error(
              "Validation completed, but the API did not return its validation ID. Reload this draft before retrying.",
            );
          const status = await get<ValidationStatus>(
            `/validations/${encodeURIComponent(validationKey)}`,
          );
          if (!sessionIsCurrent() || !fresh()) return;
          if (
            status.id !== validationKey ||
            !sameValidationIdentity(status.identity, identity)
          )
            throw new Error(
              "The saved validation does not match this revision.",
            );
          setValidation(status.result);
          setValidationId(status.id);
          setValidationStatus(status.status);
          setValidationCycle(admission.cycle ?? 1);
          setAcknowledged([]);
          await refreshEligibility(sessionIsCurrent);
        },
        undefined,
        (isCurrent) => {
          jobSessionIsCurrent = isCurrent;
        },
      );
      if (!completed) return;
    } catch (cause) {
      if (fresh() && jobSessionIsCurrent()) setError(errorText(cause));
    } finally {
      if (fresh() && jobSessionIsCurrent()) setBusy(false);
    }
  };

  const retryValidation = async (slot: Slot) => {
    if (blockNewJob()) return;
    const identity = identityFor(slot);
    if (
      !identity ||
      !validationId ||
      validationTarget?.scope !== validationScope ||
      !sameValidationIdentity(validationTarget.identity, identity)
    )
      return;
    setBusy(true);
    setError("");
    let jobSessionIsCurrent = () => true;
    try {
      const admission = await post<JobAdmission>(
        `/validations/${validationId}/retries`,
        { expectedCycle: validationCycle },
      );
      const jobId = admission.job?.id ?? admission.jobId ?? admission.id;
      if (!jobId) throw new Error("Retry request did not return a job ID.");
      const completed = await trackJob(
        jobId,
        async (_job, sessionIsCurrent) => {
          const status = await get<ValidationStatus>(
            `/validations/${encodeURIComponent(admission.validationId ?? validationId)}`,
          );
          if (!sessionIsCurrent() || !fresh()) return;
          if (
            status.id !== (admission.validationId ?? validationId) ||
            !sameValidationIdentity(status.identity, identity)
          )
            throw new Error(
              "The saved validation does not match this revision.",
            );
          setValidation(status.result);
          setValidationId(status.id);
          setValidationStatus(status.status);
          setValidationCycle(admission.cycle ?? validationCycle + 1);
          setAcknowledged([]);
          await refreshEligibility(sessionIsCurrent);
        },
        undefined,
        (isCurrent) => {
          jobSessionIsCurrent = isCurrent;
        },
      );
      if (!completed) return;
    } catch (cause) {
      if (fresh() && jobSessionIsCurrent()) setError(errorText(cause));
    } finally {
      if (fresh() && jobSessionIsCurrent()) setBusy(false);
    }
  };

  const accept = async (slot: Slot) => {
    const identity = identityFor(slot);
    if (!draftLoad || !validation || !validationId || !identity) return;
    const warningIds = validation.findings
      .filter((finding) => finding.severity === "advisory")
      .map((finding) => finding.id);
    if (!warningIds.every((id) => acknowledged.includes(id))) {
      setError("Acknowledge each advisory before accepting this revision.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await post(`/drafts/${draftLoad.draft.id}/slots/${slot}/acceptances`, {
        expectedVersion: draftLoad.draft.version,
        identity,
        validationId,
        acknowledgedWarningIds: acknowledged,
      });
      await reloadDraft();
      setNotice("Current revision accepted.");
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const requestQuote = async (operation: "whole_set" | "slot", slot?: Slot) => {
    if (blockNewJob()) return;
    if (!draftLoad || !capabilities?.generationEnabled) return;
    setBusy(true);
    setError("");
    setQuote(null);
    try {
      const value = await post<Omit<PendingQuote, "operation" | "slot">>(
        "/generation-quotes",
        { mode: draftLoad.draft.mode, operation },
      );
      setQuote({ ...value, operation, ...(slot ? { slot } : {}) });
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const generate = async (operation: "whole_set" | "slot", slot?: Slot) => {
    if (blockNewJob()) return;
    if (!draftLoad || !capabilities?.generationEnabled) return;
    if (
      !quote ||
      quote.operation !== operation ||
      quote.slot !== slot ||
      Date.parse(quote.expiresAt) <= Date.now()
    ) {
      setQuote(null);
      setError("Get a current server quote before generating.");
      return;
    }
    setBusy(true);
    setError("");
    setJobState(null);
    let jobSessionIsCurrent = () => true;
    try {
      const admission = await post<JobAdmission>(
        `/drafts/${draftLoad.draft.id}/generations`,
        {
          requestKey: key(),
          expectedVersion: draftLoad.draft.version,
          operation,
          ...(slot ? { slot } : {}),
          contextId: draftLoad.draft.contextId,
          quoteToken: quote.token,
        },
      );
      setQuote(null);
      const jobId = admission.job?.id ?? admission.jobId ?? admission.id;
      if (!jobId)
        throw new Error("Generation request did not return a job ID.");
      const completed = await trackJob(
        jobId,
        async (_job, sessionIsCurrent) => {
          await reloadDraft({ sessionIsCurrent });
        },
        undefined,
        (isCurrent) => {
          jobSessionIsCurrent = isCurrent;
        },
      );
      if (!completed) return;
    } catch (cause) {
      if (fresh() && jobSessionIsCurrent()) setError(errorText(cause));
    } finally {
      if (fresh() && jobSessionIsCurrent()) setBusy(false);
    }
  };

  const exportDraft = async () => {
    if (!draftLoad) return;
    const identityKey = exportIdentityKey;
    const requestRouteScope = routeScopeRef.current;
    const isCurrentExport = () =>
      fresh() && currentExportIdentity.current === identityKey;
    setExportArtifact(null);
    setBusy(true);
    setError("");
    try {
      const result = await post<{ text: string }>(
        `/drafts/${draftLoad.draft.id}/exports`,
        {
          expectedVersion: draftLoad.draft.version,
          scope: exportScope,
          ...(exportScope === "step" ? { step: exportSlot } : {}),
        },
      );
      if (!isCurrentExport()) return;
      setExportArtifact({
        identityKey,
        text: result.text,
        copied: false,
        clipboardUnavailable: false,
      });
      try {
        await navigator.clipboard.writeText(result.text);
        if (!isCurrentExport()) return;
        setExportArtifact((current) =>
          current?.identityKey === identityKey
            ? { ...current, copied: true }
            : current,
        );
        setTimeout(() => {
          setExportArtifact((current) =>
            current?.identityKey === identityKey
              ? { ...current, copied: false }
              : current,
          );
        }, 2500);
      } catch {
        if (!isCurrentExport()) return;
        setExportArtifact((current) =>
          current?.identityKey === identityKey
            ? { ...current, clipboardUnavailable: true }
            : current,
        );
      }
    } catch (cause) {
      if (isCurrentExport()) setError(errorText(cause));
    } finally {
      if (fresh() && routeScopeRef.current === requestRouteScope)
        setBusy(false);
    }
  };

  const deleteDraft = async () => {
    if (
      !draftLoad ||
      !window.confirm("Delete this draft and its saved message history?")
    )
      return;
    setBusy(true);
    setError("");
    try {
      await post(
        `/drafts/${draftLoad.draft.id}`,
        { expectedVersion: draftLoad.draft.version },
        "DELETE",
      );
      router.push("/studio/outbound");
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    } finally {
      if (fresh()) setBusy(false);
    }
  };

  const loadHistoryMore = async () => {
    if (!draftId || !historyCursor) return;
    try {
      const page = await get<CursorPage<HistoryItem>>(
        `/drafts/${draftId}/history?limit=30&cursor=${encodeURIComponent(historyCursor)}`,
      );
      if (fresh()) {
        setHistory((items) => [...items, ...page.items]);
        setHistoryCursor(page.nextCursor);
      }
    } catch (cause) {
      if (fresh()) setError(errorText(cause));
    }
  };

  const factRows = (
    facts: readonly Fact[],
    onChange: (facts: Fact[]) => void,
  ) => (
    <div className={styles.list}>
      {facts.map((fact, index) => (
        <div className={styles.fact} key={fact.id}>
          <input
            aria-label={`Fact ${index + 1} subject`}
            value={fact.subject}
            onChange={(event) =>
              onChange(
                facts.map((item, i) =>
                  i === index ? { ...item, subject: event.target.value } : item,
                ),
              )
            }
            placeholder="Subject"
          />
          <input
            aria-label={`Fact ${index + 1} attribute`}
            value={fact.attribute ?? ""}
            onChange={(event) =>
              onChange(
                facts.map((item, i) =>
                  i === index
                    ? { ...item, attribute: event.target.value }
                    : item,
                ),
              )
            }
            placeholder="Attribute"
          />
          <input
            aria-label={`Fact ${index + 1} statement`}
            value={fact.text}
            onChange={(event) =>
              onChange(
                facts.map((item, i) =>
                  i === index ? { ...item, text: event.target.value } : item,
                ),
              )
            }
            placeholder="One factual statement"
          />
          <select
            aria-label={`Fact ${index + 1} classification`}
            value={fact.classification}
            onChange={(event) =>
              onChange(
                facts.map((item, i) =>
                  i === index
                    ? {
                        ...item,
                        classification: event.target
                          .value as Fact["classification"],
                      }
                    : item,
                ),
              )
            }
          >
            <option value="confirmed">Confirmed</option>
            <option value="hypothesis">Hypothesis</option>
            <option value="excluded">Excluded</option>
          </select>
          <button
            type="button"
            aria-label={`Remove fact ${index + 1}`}
            onClick={() => onChange(facts.filter((_, i) => i !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <Button
        onClick={() =>
          onChange([
            ...facts,
            {
              id: key(),
              subject: "",
              attribute: "",
              text: "",
              classification: "confirmed",
            },
          ])
        }
      >
        Add fact
      </Button>
    </div>
  );

  const resourceSections = useMemo(
    () => ({ briefs, prospects }),
    [briefs, prospects],
  );
  const currentDraftProspect = draftLoad
    ? prospects.find((item) => item.id === draftLoad.draft.prospectId)
    : undefined;
  if (workspace.status !== "ready")
    return (
      <section className={styles.page}>
        <PageHeader title="LinkedIn outbound" />
        <p role="status">Choose an available workspace to continue.</p>
      </section>
    );
  return (
    <main className={styles.page}>
      <PageHeader
        title={draftId ? "LinkedIn message draft" : "LinkedIn outbound"}
      >
        {draftId && (
          <Button onClick={() => navigate("/studio/outbound")}>
            All outbound drafts
          </Button>
        )}
      </PageHeader>
      {error && (
        <div className={`${styles.notice} ${styles.error}`} role="alert">
          {error}
          {/409|changed|conflict/i.test(error) && draftId && (
            <button
              type="button"
              onClick={() => void reloadCurrentPreservingText()}
            >
              Load current saved version and keep my text
            </button>
          )}
        </div>
      )}
      {contextLoadError && (
        <div className={`${styles.notice} ${styles.error}`} role="alert">
          {contextLoadError}
        </div>
      )}
      {notice && (
        <div className={`${styles.notice} ${styles.success}`} role="status">
          {notice}
        </div>
      )}
      {busy && (
        <div className={styles.notice} role="status">
          Saving or checking workspace…
        </div>
      )}
      {!capabilities && (
        <div className={styles.notice} role="status">
          Checking outbound review and generation availability…
        </div>
      )}
      {capabilities &&
        (!capabilities.reviewEnabled || !capabilities.generationEnabled) && (
          <div className={styles.notice} role="status">
            {capabilities.reviewEnabled
              ? "Review is available."
              : "Semantic review is unavailable. Saved drafts can still be edited."}{" "}
            {capabilities.generationEnabled
              ? "Generation is available after a server quote."
              : "Generation is disabled until its provider and billing gates are ready."}
            {capabilities.missing.length > 0 && (
              <span> Missing: {capabilities.missing.join(", ")}.</span>
            )}
          </div>
        )}

      {!draftId ? (
        <>
          <section className={styles.panel} aria-labelledby="brief-heading">
            <h2 id="brief-heading">Your message brief</h2>
            <div className={styles.row}>
              <label className={styles.field}>
                Load saved brief
                <select
                  aria-label="Load saved brief"
                  value={selectedBrief?.id ?? ""}
                  onChange={(event) => {
                    const resource =
                      briefs.find((item) => item.id === event.target.value) ??
                      null;
                    setSelectedBrief(resource);
                    setBriefForm(
                      resource?.snapshot ?? {
                        sender: "",
                        offer: "",
                        audience: "",
                        cta: "",
                        tone: "concise, professional, conversational",
                        language: "en",
                        facts: [],
                      },
                    );
                    setBriefDirty(false);
                  }}
                >
                  <option value="">New brief</option>
                  {resourceSections.briefs.map((resource) => (
                    <option key={resource.id} value={resource.id}>
                      {resource.snapshot.offer || resource.snapshot.sender}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                disabled={busy || (!briefDirty && Boolean(selectedBrief))}
                onClick={() => void saveBrief()}
              >
                {selectedBrief ? "Save brief revision" : "Save brief"}
              </Button>
            </div>
            <div className={styles.grid}>
              <Field
                label="Sender"
                value={briefForm.sender}
                onChange={(sender) => {
                  setBriefForm({ ...briefForm, sender });
                  setBriefDirty(true);
                }}
              />
              <Field
                label="Offer"
                value={briefForm.offer}
                onChange={(offer) => {
                  setBriefForm({ ...briefForm, offer });
                  setBriefDirty(true);
                }}
              />
              <Field
                label="Audience"
                value={briefForm.audience}
                onChange={(audience) => {
                  setBriefForm({ ...briefForm, audience });
                  setBriefDirty(true);
                }}
              />
              <Field
                label="Call to action"
                value={briefForm.cta}
                onChange={(cta) => {
                  setBriefForm({ ...briefForm, cta });
                  setBriefDirty(true);
                }}
              />
              <Field
                label="Tone"
                value={briefForm.tone}
                onChange={(tone) => {
                  setBriefForm({ ...briefForm, tone });
                  setBriefDirty(true);
                }}
              />
            </div>
            <h3>Business facts</h3>
            {factRows(briefForm.facts, (facts) => {
              setBriefForm({ ...briefForm, facts });
              setBriefDirty(true);
            })}
          </section>
          <section className={styles.panel} aria-labelledby="prospect-heading">
            <h2 id="prospect-heading">Recipient</h2>
            <div className={styles.row}>
              <label className={styles.field}>
                Load saved prospect
                <select
                  aria-label="Load saved prospect"
                  value={selectedProspect?.id ?? ""}
                  onChange={(event) => {
                    const resource =
                      prospects.find(
                        (item) => item.id === event.target.value,
                      ) ?? null;
                    setSelectedProspect(resource);
                    setProspectForm(
                      resource?.snapshot ?? {
                        name: "",
                        role: "",
                        company: "",
                        facts: [],
                      },
                    );
                    setProspectDirty(false);
                  }}
                >
                  <option value="">New prospect</option>
                  {resourceSections.prospects.map((resource) => (
                    <option key={resource.id} value={resource.id}>
                      {resource.snapshot.name} ·{" "}
                      {resource.snapshot.company || resource.snapshot.role}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                disabled={busy || (!prospectDirty && Boolean(selectedProspect))}
                onClick={() => void saveProspect()}
              >
                {selectedProspect ? "Save prospect revision" : "Save prospect"}
              </Button>
            </div>
            <div className={styles.grid}>
              <Field
                label="Name"
                value={prospectForm.name}
                onChange={(name) => {
                  setProspectForm({ ...prospectForm, name });
                  setProspectDirty(true);
                }}
              />
              <Field
                label="Role"
                value={prospectForm.role}
                onChange={(role) => {
                  setProspectForm({ ...prospectForm, role });
                  setProspectDirty(true);
                }}
              />
              <Field
                label="Company"
                value={prospectForm.company}
                onChange={(company) => {
                  setProspectForm({ ...prospectForm, company });
                  setProspectDirty(true);
                }}
              />
              <Field
                label="Profile link (optional)"
                value={prospectForm.profileUrl ?? ""}
                onChange={(profileUrl) => {
                  setProspectForm({ ...prospectForm, profileUrl });
                  setProspectDirty(true);
                }}
              />
            </div>
            <h3>Recipient facts and hypotheses</h3>
            {factRows(prospectForm.facts, (facts) => {
              setProspectForm({ ...prospectForm, facts });
              setProspectDirty(true);
            })}
          </section>
          {selectedProspect && (
            <Button
              disabled={busy || prospectDirty}
              onClick={() => void deleteProspect()}
            >
              Delete this prospect and its outbound content
            </Button>
          )}
          {context && (
            <ContextPanel
              context={context}
              busy={busy}
              jobPending={hasPendingJob}
              validatorVersion={capabilities?.validatorVersion}
              choices={resolutionChoices}
              replacements={replacementText}
              setChoice={(id, value) =>
                setResolutionChoices((items) => ({ ...items, [id]: value }))
              }
              setReplacement={(id, value) =>
                setReplacementText((items) => ({ ...items, [id]: value }))
              }
              onResolve={() => void resolveContext()}
              onReview={() => void reviewContext(context)}
              onConfirm={() => void confirmContext()}
            />
          )}
          <section className={styles.panel}>
            <h2>Capture and confirm context</h2>
            <p className={styles.muted}>
              A review checks the saved context. Confirm the current clear
              review before creating a draft.
            </p>
            <div className={styles.row}>
              <Button
                disabled={
                  busy ||
                  !selectedBrief ||
                  !selectedProspect ||
                  briefDirty ||
                  prospectDirty
                }
                onClick={() => void captureContext()}
              >
                Capture context and review
              </Button>
              <label className={styles.field}>
                Draft mode
                <select
                  value={draftMode}
                  onChange={(event) => setDraftMode(event.target.value as Mode)}
                >
                  <option value="existing_connection">
                    Existing connection · 3 messages
                  </option>
                  <option value="connection_request">
                    Connection request · note
                  </option>
                </select>
              </label>
              <Button
                disabled={
                  busy ||
                  !context?.confirmedReviewVersion ||
                  context.confirmedReviewVersion !== context.reviewVersion ||
                  context.status !== "clear" ||
                  !contextReviewIsCurrent(
                    context,
                    capabilities?.validatorVersion,
                  ) ||
                  context.reviewFindings?.some(
                    (finding) => finding.severity === "blocking",
                  )
                }
                onClick={() => void createDraft()}
              >
                Create draft
              </Button>
            </div>
          </section>
          <section className={styles.panel}>
            <div className={styles.row}>
              <h2>Saved outbound drafts</h2>
              <Button disabled={busy} onClick={() => void loadLists()}>
                Refresh
              </Button>
            </div>
            {drafts.length ? (
              <div className={styles.list}>
                {drafts.map((item) => (
                  <article className={styles.item} key={item.id}>
                    <strong>
                      {item.mode === "connection_request"
                        ? "Connection request"
                        : "Existing connection"}
                    </strong>
                    <span className={styles.muted}>
                      Draft {item.id.slice(0, 8)} · version {item.version}
                    </span>
                    <Button
                      onClick={() => navigate(`/studio/outbound/${item.id}`)}
                    >
                      Open draft
                    </Button>
                  </article>
                ))}
              </div>
            ) : (
              <p className={styles.muted}>
                No outbound drafts in this workspace yet.
              </p>
            )}
            {(briefCursor || prospectCursor || draftCursor) && (
              <Button disabled={busy} onClick={() => void loadLists(true)}>
                Load more saved items
              </Button>
            )}
          </section>
        </>
      ) : draftLoad ? (
        <section className={styles.panel}>
          <div className={styles.row}>
            <div>
              <h2>
                {draftLoad.context.prospectSnapshot.name} ·{" "}
                {draftLoad.context.prospectSnapshot.company}
              </h2>
              <p className={styles.muted}>
                {draftLoad.draft.mode === "connection_request"
                  ? "Connection request"
                  : "Existing connection"}{" "}
                · draft version {draftLoad.draft.version} · context{" "}
                {draftLoad.context.status}
              </p>
            </div>
            <Button
              disabled={busy || unsaved}
              onClick={() => void deleteDraft()}
            >
              Delete draft
            </Button>
          </div>
          <section className={styles.notice}>
            <strong>Context snapshot</strong>
            <p>
              {draftLoad.context.briefSnapshot.sender} ·{" "}
              {draftLoad.context.briefSnapshot.offer}
            </p>
            <p>
              {draftLoad.context.prospectSnapshot.role} ·{" "}
              {draftLoad.context.prospectSnapshot.company}
            </p>
          </section>
          <section className={styles.panel}>
            <h3>Prepare a context update</h3>
            <div className={styles.grid}>
              <label className={styles.field}>
                Saved brief
                <select
                  value={alternativeBriefId}
                  onChange={(event) =>
                    setAlternativeBriefId(event.target.value)
                  }
                >
                  <option value="">Choose a brief</option>
                  {briefs.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.snapshot.offer || item.snapshot.sender}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                Same prospect
                <select
                  value={alternativeProspectId || draftLoad.draft.prospectId}
                  onChange={(event) =>
                    setAlternativeProspectId(event.target.value)
                  }
                >
                  <option value={draftLoad.draft.prospectId}>
                    {currentDraftProspect?.snapshot.name ??
                      draftLoad.context.prospectSnapshot.name}{" "}
                    ·{" "}
                    {currentDraftProspect?.snapshot.company ??
                      draftLoad.context.prospectSnapshot.company}
                  </option>
                </select>
              </label>
            </div>
            <Button
              disabled={busy || unsaved || !alternativeBriefId}
              onClick={() => void captureAlternativeContext()}
            >
              Capture and review context update
            </Button>
          </section>
          {context && context.id !== draftLoad.draft.contextId && (
            <ContextPanel
              context={context}
              busy={busy}
              jobPending={hasPendingJob}
              validatorVersion={capabilities?.validatorVersion}
              choices={resolutionChoices}
              replacements={replacementText}
              setChoice={(id, value) =>
                setResolutionChoices((items) => ({ ...items, [id]: value }))
              }
              setReplacement={(id, value) =>
                setReplacementText((items) => ({ ...items, [id]: value }))
              }
              onResolve={() => void resolveContext()}
              onReview={() => void reviewContext(context)}
              onConfirm={() => void confirmContext()}
            />
          )}
          {context &&
            context.id !== draftLoad.draft.contextId &&
            context.status === "clear" &&
            context.confirmedReviewVersion === context.reviewVersion &&
            contextReviewIsCurrent(context, capabilities?.validatorVersion) &&
            !context.reviewFindings?.some(
              (finding) => finding.severity === "blocking",
            ) && (
              <Button
                disabled={busy || unsaved}
                onClick={() => void adoptConfirmedContext()}
              >
                Adopt this confirmed context
              </Button>
            )}
          {slotsByMode[draftLoad.draft.mode].map((slot) => {
            const selected = draftLoad.draft.selected[slot];
            const localText = messageText[slot] ?? "";
            const dirty = localText !== (selected?.text ?? "");
            const currentIdentity = identityFor(slot);
            const validationIsCurrent =
              validationTarget?.scope === validationScope &&
              sameValidationIdentity(
                validationTarget.identity,
                currentIdentity,
              );
            const selectedValidation =
              validationIsCurrent &&
              sameValidationIdentity(validation?.identity, currentIdentity)
                ? validation
                : null;
            const selectedValidationStatus = validationIsCurrent
              ? validationStatus
              : null;
            const selectedValidationId = validationIsCurrent
              ? validationId
              : null;
            const warningFindings =
              selectedValidation?.findings.filter(
                (finding) => finding.severity === "advisory",
              ) ?? [];
            const currentEligibility = draftLoad.eligibility[slot];
            const acceptance = draftLoad.draft.acceptances[slot];
            const acceptedCurrentRevision = Boolean(
              currentIdentity &&
                acceptance &&
                sameValidationIdentity(acceptance.identity, currentIdentity),
            );
            return (
              <div className={styles.slot} key={slot}>
                <div className={styles.row}>
                  <h3>{labels[slot]}</h3>
                  {draftLoad.draft.acceptances[slot] && (
                    <span className={styles.notice}>
                      Accepted current revision
                    </span>
                  )}
                </div>
                <label className={styles.field}>
                  {labels[slot]} text
                  <textarea
                    className={styles.message}
                    value={localText}
                    maxLength={10_000}
                    onChange={(event) => {
                      setQuote(null);
                      setMessageText((items) => ({
                        ...items,
                        [slot]: event.target.value,
                      }));
                    }}
                  />
                  <span className={styles.counter}>
                    {count(localText)} characters
                  </span>
                </label>
                {serverVersionText[slot] !== undefined &&
                  serverVersionText[slot] !== localText && (
                    <section className={styles.notice}>
                      <strong>Current saved revision</strong>
                      <p className={styles.historyText}>
                        {serverVersionText[slot] ||
                          "No revision is currently selected."}
                      </p>
                      <Button
                        disabled={busy}
                        onClick={() => {
                          setMessageText((items) => ({
                            ...items,
                            [slot]: serverVersionText[slot] ?? "",
                          }));
                          setServerVersionText((items) => {
                            const next = { ...items };
                            delete next[slot];
                            return next;
                          });
                        }}
                      >
                        Use saved revision in editor
                      </Button>
                    </section>
                  )}
                <div className={styles.row}>
                  <Button
                    disabled={busy || !dirty}
                    onClick={() => void saveText(slot)}
                  >
                    Save revision
                  </Button>
                  <Button
                    disabled={
                      busy ||
                      hasPendingJob ||
                      !selected ||
                      unsaved ||
                      !capabilities?.reviewEnabled
                    }
                    onClick={() => void validate(slot)}
                  >
                    Review this revision
                  </Button>
                  <Button
                    disabled={
                      busy ||
                      hasPendingJob ||
                      !capabilities?.generationEnabled ||
                      unsaved
                    }
                    onClick={() => void requestQuote("slot", slot)}
                  >
                    Get step quote
                  </Button>
                  {quote?.operation === "slot" && quote.slot === slot && (
                    <>
                      <p className={styles.muted}>
                        Quote: {quote.amount} credits · expires{" "}
                        {new Date(quote.expiresAt).toLocaleTimeString()}
                      </p>
                      <Button
                        disabled={
                          busy ||
                          hasPendingJob ||
                          !capabilities?.generationEnabled ||
                          unsaved
                        }
                        onClick={() => void generate("slot", slot)}
                      >
                        Confirm and generate · {quote.amount} credits
                      </Button>
                    </>
                  )}
                  {slot === slotsByMode[draftLoad.draft.mode][0] && (
                    <>
                      <Button
                        disabled={
                          busy ||
                          hasPendingJob ||
                          !capabilities?.generationEnabled ||
                          unsaved
                        }
                        onClick={() => void requestQuote("whole_set")}
                      >
                        Get full set quote
                      </Button>
                      {quote?.operation === "whole_set" && (
                        <>
                          <p className={styles.muted}>
                            Quote: {quote.amount} credits · expires{" "}
                            {new Date(quote.expiresAt).toLocaleTimeString()}
                          </p>
                          <Button
                            disabled={
                              busy ||
                              hasPendingJob ||
                              !capabilities?.generationEnabled ||
                              unsaved
                            }
                            onClick={() => void generate("whole_set")}
                          >
                            Confirm full set · {quote.amount} credits
                          </Button>
                        </>
                      )}
                    </>
                  )}
                </div>
                {currentEligibility && (
                  <p className={styles.muted}>
                    {acceptedCurrentRevision && currentEligibility.eligible
                      ? "Eligible for export."
                      : currentEligibility.eligible
                        ? "Review passed. Accept this revision before exporting."
                        : currentEligibility.reasons.join(" ")}
                  </p>
                )}
                {(selectedValidation || selectedValidationStatus) && (
                  <section aria-label={`${labels[slot]} review`}>
                    <h4>
                      Review:{" "}
                      {selectedValidation?.status ?? selectedValidationStatus}
                    </h4>
                    {selectedValidation?.findings.map((finding) => (
                      <div className={styles.item} key={finding.id}>
                        <strong>
                          {finding.severity === "blocking"
                            ? "Blocking"
                            : "Advisory"}
                          : {finding.message}
                        </strong>
                      </div>
                    ))}
                    {warningFindings.map((finding) => (
                      <label className={styles.warning} key={finding.id}>
                        <input
                          type="checkbox"
                          checked={acknowledged.includes(finding.id)}
                          onChange={(event) =>
                            setAcknowledged((items) =>
                              event.target.checked
                                ? [...new Set([...items, finding.id])]
                                : items.filter((id) => id !== finding.id),
                            )
                          }
                        />
                        I acknowledge: {finding.message}
                      </label>
                    ))}
                    {selectedValidationStatus === "unavailable" &&
                      selectedValidationId && (
                        <Button
                          disabled={busy || hasPendingJob}
                          onClick={() => void retryValidation(slot)}
                        >
                          Retry this review
                        </Button>
                      )}
                    <Button
                      disabled={
                        busy ||
                        unsaved ||
                        selectedValidation?.status !== "pass" ||
                        !warningFindings.every((finding) =>
                          acknowledged.includes(finding.id),
                        ) ||
                        !(
                          currentEligibility?.canAcceptWithAcknowledgements ??
                          currentEligibility?.eligible
                        )
                      }
                      onClick={() => void accept(slot)}
                    >
                      Accept reviewed revision
                    </Button>
                  </section>
                )}
                <section>
                  <h4>Saved alternatives</h4>
                  <div className={styles.list}>
                    {history
                      .filter(
                        (
                          item,
                        ): item is Extract<
                          HistoryItem,
                          { kind: "text_revision" }
                        > =>
                          item.kind === "text_revision" &&
                          item.value.slot === slot,
                      )
                      .map((item) => (
                        <article className={styles.item} key={item.id}>
                          <span className={styles.muted}>
                            {item.value.provenance} ·{" "}
                            {new Date(item.createdAt).toLocaleString()}
                          </span>
                          <p className={styles.historyText}>
                            {item.value.text}
                          </p>
                          {selected?.id === item.id ? (
                            <strong>Selected</strong>
                          ) : (
                            <Button
                              disabled={busy || unsaved}
                              onClick={() => void selectRevision(slot, item.id)}
                            >
                              Select this saved revision
                            </Button>
                          )}
                        </article>
                      ))}
                  </div>
                </section>
              </div>
            );
          })}
          {jobState && (
            <div className={styles.notice} role="status">
              Work status: {jobState.state}
              {jobState.attemptCount !== undefined
                ? ` · attempt ${jobState.attemptCount}`
                : ""}
              {jobTimedOut && (
                <>
                  <p>
                    This job is still running. Its status is saved in this URL.
                  </p>
                  <Button disabled={busy} onClick={() => void checkJobStatus()}>
                    Check status
                  </Button>
                </>
              )}
            </div>
          )}
          <section className={styles.stickyActions}>
            <h3>Export approved text</h3>
            <div className={styles.row}>
              <select
                aria-label="Export scope"
                value={exportScope}
                onChange={(event) =>
                  setExportScope(event.target.value as typeof exportScope)
                }
              >
                {draftLoad.draft.mode === "connection_request" ? (
                  <option value="selected_note">
                    Selected connection note
                  </option>
                ) : (
                  <>
                    <option value="sequence">
                      Full three-message sequence
                    </option>
                    <option value="step">One message step</option>
                  </>
                )}
              </select>
              {exportScope === "step" && (
                <select
                  aria-label="Export step"
                  value={exportSlot}
                  onChange={(event) =>
                    setExportSlot(event.target.value as Slot)
                  }
                >
                  {slotsByMode[draftLoad.draft.mode].map((slot) => (
                    <option key={slot} value={slot}>
                      {labels[slot]}
                    </option>
                  ))}
                </select>
              )}
              <Button
                disabled={busy || unsaved}
                onClick={() => void exportDraft()}
              >
                Copy approved export
              </Button>
              {visibleExportArtifact?.copied && (
                <span role="status">Copied</span>
              )}
            </div>
            {visibleExportArtifact && (
              <>
                <p role="status">
                  {visibleExportArtifact.clipboardUnavailable
                    ? "Clipboard is unavailable. Select the approved text below and copy it."
                    : visibleExportArtifact.copied
                      ? "Approved text copied to clipboard. The approved preview remains available below."
                      : "Approved export is ready. Select the preview below if automatic copy did not reach your clipboard."}
                </p>
                <label className={styles.field}>
                  Approved export text
                  <textarea readOnly value={visibleExportArtifact.text} />
                </label>
              </>
            )}
          </section>
          <section className={styles.panel}>
            <div className={styles.row}>
              <h2>History</h2>
              {historyCursor && (
                <Button disabled={busy} onClick={() => void loadHistoryMore()}>
                  Load older history
                </Button>
              )}
            </div>
            {history.map((item) => (
              <article className={styles.item} key={`${item.kind}-${item.id}`}>
                <strong>
                  {item.kind === "text_revision"
                    ? `Saved ${labels[item.value.slot]}`
                    : `Acceptance · ${item.value.active ? "active" : "invalidated"}`}
                </strong>
                <span className={styles.muted}>
                  {new Date(item.createdAt).toLocaleString()}
                </span>
                {item.kind === "text_revision" && (
                  <p className={styles.historyText}>{item.value.text}</p>
                )}
              </article>
            ))}
          </section>
        </section>
      ) : (
        <section className={styles.panel} role="status">
          {draftLoadError ? "Saved draft unavailable." : "Loading saved draft…"}
        </section>
      )}
    </main>
  );
}

function Field({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className={styles.field}>
      {label}
      <input value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function ContextPanel({
  context,
  busy,
  jobPending,
  validatorVersion,
  choices,
  replacements,
  setChoice,
  setReplacement,
  onResolve,
  onReview,
  onConfirm,
}: {
  context: Context & { reviewFindings?: readonly Finding[] };
  busy: boolean;
  jobPending: boolean;
  validatorVersion?: string;
  choices: Record<string, string>;
  replacements: Record<string, string>;
  setChoice: (id: string, value: string) => void;
  setReplacement: (id: string, value: string) => void;
  onResolve: () => void;
  onReview: () => void;
  onConfirm: () => void;
}) {
  const hasBlockingFinding =
    context.reviewFindings?.some(
      (finding) => finding.severity === "blocking",
    ) ?? false;
  return (
    <section className={styles.panel} aria-labelledby="context-review-title">
      <h2 id="context-review-title">Context review · {context.status}</h2>
      <p className={styles.muted}>
        Snapshot {context.id.slice(0, 8)} · review version{" "}
        {context.reviewVersion}
        {context.confirmedReviewVersion
          ? ` · confirmed ${context.confirmedReviewVersion}`
          : ""}
      </p>
      {context.facts.map((fact) => (
        <p className={styles.item} key={fact.id}>
          <strong>{fact.classification}</strong> · {fact.text}
          {fact.sourceUrl && (
            <>
              {" "}
              ·{" "}
              <a href={fact.sourceUrl} target="_blank" rel="noreferrer">
                Source
              </a>
            </>
          )}
        </p>
      ))}
      {context.conflicts.length > 0 && (
        <>
          <h3>Resolve each conflict</h3>
          {context.conflicts.map((conflict) => (
            <fieldset className={styles.item} key={conflict.id}>
              <legend>{conflict.reason}</legend>
              {conflict.factIds.map((factId) => {
                const fact = context.facts.find((item) => item.id === factId);
                return (
                  <label className={styles.warning} key={factId}>
                    <input
                      type="radio"
                      name={`conflict-${conflict.id}`}
                      checked={choices[conflict.id] === factId}
                      onChange={() => setChoice(conflict.id, factId)}
                    />
                    Keep: {fact?.text}
                  </label>
                );
              })}
              <label className={styles.warning}>
                <input
                  type="radio"
                  name={`conflict-${conflict.id}`}
                  checked={choices[conflict.id] === "exclude_all"}
                  onChange={() => setChoice(conflict.id, "exclude_all")}
                />
                Exclude all conflicting statements
              </label>
              <label className={styles.warning}>
                <input
                  type="radio"
                  name={`conflict-${conflict.id}`}
                  checked={choices[conflict.id] === "replace"}
                  onChange={() => setChoice(conflict.id, "replace")}
                />
                Replace with an explicit clarification
              </label>
              {choices[conflict.id] === "replace" && (
                <label className={styles.field}>
                  Clarification
                  <textarea
                    value={replacements[conflict.id] ?? ""}
                    onChange={(event) =>
                      setReplacement(conflict.id, event.target.value)
                    }
                  />
                </label>
              )}
            </fieldset>
          ))}
          <Button disabled={busy} onClick={onResolve}>
            Save resolutions as a new context
          </Button>
        </>
      )}
      {context.reviewFindings?.length ? (
        <section aria-label="Semantic context findings">
          <h3>Review findings</h3>
          {context.reviewFindings.map((finding) => (
            <article className={styles.item} key={finding.id}>
              <strong>
                {finding.severity === "blocking" ? "Blocking" : "Advisory"}:
              </strong>{" "}
              {finding.message}
            </article>
          ))}
        </section>
      ) : null}
      {context.status === "pending" || context.status === "unavailable" ? (
        <Button disabled={busy || jobPending} onClick={onReview}>
          {context.status === "unavailable"
            ? "Retry context review"
            : "Review context"}
        </Button>
      ) : null}
      {context.status === "clear" &&
        !contextReviewIsCurrent(context, validatorVersion) && (
          <section role="status">
            <p>
              This review used {context.reviewerVersion}. Review again with the
              current validator before confirming this context.
            </p>
            <Button disabled={busy || !validatorVersion} onClick={onReview}>
              Review with current validator
            </Button>
          </section>
        )}
      {context.status === "clear" &&
        contextReviewIsCurrent(context, validatorVersion) &&
        !hasBlockingFinding &&
        context.confirmedReviewVersion !== context.reviewVersion && (
          <Button disabled={busy} onClick={onConfirm}>
            Confirm this clear context
          </Button>
        )}
    </section>
  );
}
