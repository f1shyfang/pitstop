"use client";
import { useAuth } from "@clerk/nextjs";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useWorkspace } from "@/components/providers/workspace-provider";
import { ApiError } from "@/lib/client/api-fetch";
import { usePerformanceRequest } from "./api";

const revisionSchema = z.union([
  z.number().int().nonnegative().safe(),
  z
    .string()
    .regex(/^(0|[1-9][0-9]*)$/u)
    .transform(Number)
    .pipe(z.number().int().nonnegative().safe()),
]);
const sourceSchema = z.object({
  source_id: z.uuid(),
  provider: z.string().min(1),
  upstream_account_id: z.uuid().nullable().optional(),
  state: z.enum(["active", "disabled", "unavailable", "failed"]),
  configuration_revision: revisionSchema,
  configured: z.boolean(),
});
const pageSchema = z.object({
  items: z.array(sourceSchema).max(200),
  nextCursor: z.uuid().nullable(),
});
const metadataSchema = z.object({
  accountId: z.uuid(),
  accountRevision: z.number().int().positive().safe(),
  availability: z.enum(["available", "unavailable"]),
  verifiedAt: z.iso.datetime(),
});
const receiptSchema = z.object({
  sourceId: z.uuid(),
  configurationRevision: z.number().int().positive().safe(),
  state: z.enum(["active", "disabled"]),
});
type Source = z.infer<typeof sourceSchema>;
type Receipt = z.infer<typeof receiptSchema>;
type Option = {
  accountId: string;
  provider: "youtube" | "meta";
  label: string;
  state: "connected" | "unavailable";
};
type Intent = {
  token: object;
  sequence: number;
  path: string;
  method: "POST" | "PUT";
  body: string;
  key: string;
  provider: string;
  accountId?: string;
  sourceId?: string;
  expectedRevision?: number;
  state: "active" | "disabled";
  phase: "pending" | "uncertain" | "refused" | "acknowledged";
  minimumRead: number;
  receipt?: Receipt;
};
const sourcesPath = "/api/workspaces/:workspaceId/performance/sources";
// The app replaces this entire subtree during membership rechecks. Retain only
// one fixed, short-lived denial notice; never retain a command, result or callback.
let accessNotice: {
  identity: string;
  session: string;
  generation: number;
  sequence: number;
  createdAt: number;
  denied: boolean;
  rechecked: boolean;
} | null = null;
let commandSequence = 0;
const noticeTtl = 60_000;
const setupUnavailable =
  "Verified Analytics account configuration is unavailable. Reconnect the account or refresh its metadata.";
function knownSetupRefusal(error: unknown, intent: Intent) {
  return (
    intent.state === "active" &&
    error instanceof ApiError &&
    error.status === 503 &&
    error.code === "PROVIDER_UNAVAILABLE" &&
    error.message === setupUnavailable
  );
}
function knownAnalyticsDenial(error: unknown, intent: Intent) {
  return (
    intent.state === "active" &&
    error instanceof ApiError &&
    error.status === 403 &&
    error.code === "FORBIDDEN" &&
    error.message === "Analytics access is unavailable"
  );
}
export function MetricsSources() {
  const workspace = useWorkspace(),
    auth = useAuth();
  const enabled = !!(
    auth.isLoaded &&
    auth.isSignedIn &&
    auth.sessionId &&
    workspace.status === "ready" &&
    workspace.actor?.id &&
    workspace.selectedWorkspace?.id
  );
  const identity = JSON.stringify([
    auth.sessionId,
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
  ]);
  if (accessNotice) {
    if (
      (accessNotice.denied &&
        Date.now() - accessNotice.createdAt > noticeTtl) ||
      (auth.isLoaded &&
        (!auth.isSignedIn || auth.sessionId !== accessNotice.session)) ||
      (workspace.status === "ready" &&
        (identity !== accessNotice.identity ||
          workspace.selectedWorkspace?.role !== "owner"))
    )
      accessNotice = null;
    else if (
      workspace.status === "ready" &&
      workspace.generation !== accessNotice.generation
    )
      accessNotice.rechecked = true;
  }
  const scope = JSON.stringify([
    enabled,
    auth.sessionId,
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    workspace.selectedWorkspace?.role,
    workspace.generation,
    workspace.status,
  ]);
  const liveScope = useRef(scope);
  liveScope.current = scope;
  return (
    <MetricsSourceControl
      key={scope}
      enabled={enabled}
      identity={identity}
      session={auth.sessionId ?? ""}
      scopeCurrent={() => liveScope.current === scope}
    />
  );
}
function MetricsSourceControl({
  enabled,
  identity,
  session,
  scopeCurrent,
}: {
  identity: string;
  session: string;
  enabled: boolean;
  scopeCurrent: () => boolean;
}) {
  const workspace = useWorkspace(),
    request = usePerformanceRequest();
  const readSources = usePerformanceRequest("resource-denied");
  const readSourcesRef = useRef(readSources);
  readSourcesRef.current = readSources;
  const requestRef = useRef(request);
  requestRef.current = request;
  const guard = useRef(scopeCurrent);
  guard.current = scopeCurrent;
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const expected = useRef([
    workspace.actor?.id,
    workspace.selectedWorkspace?.id,
    workspace.selectedWorkspace?.role,
    workspace.generation,
    workspace.status,
  ]);
  const live = useRef(true);
  const current = useCallback(() => {
    const actual = workspaceRef.current.current();
    return (
      live.current &&
      guard.current() &&
      enabled &&
      JSON.stringify([
        actual.actor?.id,
        actual.selectedWorkspace?.id,
        actual.selectedWorkspace?.role,
        actual.generation,
        actual.status,
      ]) === JSON.stringify(expected.current)
    );
  }, [enabled]);
  const [accessDenied, setAccessDenied] = useState(false);
  // Owners can read sources while account access is separately unavailable.
  // A successful concurrent source read must not cause an automatic retry.
  const [optionsUnavailable, setOptionsUnavailable] = useState(false);
  const [sources, setSources] = useState<Source[]>([]),
    [sourceCursor, setSourceCursor] = useState<string | null>(null),
    [options, setOptions] = useState<Option[]>([]),
    [provider, setProvider] = useState<"youtube" | "meta">("youtube"),
    [account, setAccount] = useState(""),
    [cursor, setCursor] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [commandError, setCommandError] = useState(""),
    [, setNoticeRevision] = useState(0),
    [listPhase, setListPhase] = useState<"loading" | "ready" | "error">(
      "loading",
    ),
    [listError, setListError] = useState(""),
    [reading, setReading] = useState(false),
    [lastRead, setLastRead] = useState(0),
    [intent, setIntent] = useState<Intent | null>(null);
  const intentRef = useRef<Intent | null>(null),
    busyRef = useRef(false),
    readVersion = useRef(0),
    readSequence = useRef(0),
    readingRef = useRef(false),
    readController = useRef<AbortController | null>(null),
    floors = useRef(new Map<string, Source>()),
    receiptFloors = useRef(new Map<string, Receipt>());
  const optionEpoch = useRef(0),
    providerRef = useRef(provider),
    accountRef = useRef(account);
  providerRef.current = provider;
  accountRef.current = account;
  const canManage = enabled && workspace.selectedWorkspace?.role === "owner";
  const updateIntent = (next: Intent | null) => {
    intentRef.current = next;
    setIntent(next);
  };
  function invalidateRead() {
    readVersion.current++;
    readController.current?.abort();
    readingRef.current = false;
    setReading(false);
    setLastRead(0);
    setSources([]);
    setSourceCursor(null);
    setListPhase("error");
    setListError("");
  }
  const loadSources = useCallback(
    async (reset = true, cursorValue?: string | null) => {
      if (!current() || readingRef.current) return;
      const version = ++readVersion.current,
        sequence = ++readSequence.current;
      readController.current?.abort();
      const controller = new AbortController();
      readController.current = controller;
      readingRef.current = true;
      const valid = () =>
        current() &&
        version === readVersion.current &&
        !controller.signal.aborted;
      setReading(true);
      setListError("");
      if (reset) {
        setSources([]);
        setSourceCursor(null);
        setListPhase("loading");
        setLastRead(0);
      }
      try {
        const parsed = pageSchema.safeParse(
          await readSourcesRef.current<unknown>(
            cursorValue
              ? `${sourcesPath}?cursor=${encodeURIComponent(cursorValue)}`
              : sourcesPath,
            { signal: controller.signal },
          ),
        );
        if (!valid()) return;
        if (!parsed.success)
          throw Error(
            "Source settings could not be verified. Refresh sources.",
          );
        const result = parsed.data;
        const unique = new Map<string, Source>();
        for (const row of result.items) {
          const prior =
            unique.get(row.source_id) ?? floors.current.get(row.source_id);
          const command = intentRef.current;
          const knownReceipt = receiptFloors.current.get(row.source_id);
          const pendingReceipt =
            command?.receipt?.sourceId === row.source_id
              ? command.receipt
              : undefined;
          const receipt =
            pendingReceipt &&
            (!knownReceipt ||
              pendingReceipt.configurationRevision >
                knownReceipt.configurationRevision)
              ? pendingReceipt
              : knownReceipt;
          if (
            command?.method === "POST" &&
            command.receipt?.sourceId === row.source_id &&
            (row.provider !== command.provider ||
              row.upstream_account_id !== command.accountId ||
              !row.configured)
          ) {
            const next: Intent = {
              ...command,
              phase: "uncertain",
              receipt: undefined,
              minimumRead: readSequence.current + 1,
            };
            intentRef.current = next;
            setIntent(next);
            throw Error(
              "Source receipt does not match the selected account. Retry the original command or refresh sources.",
            );
          }
          if (
            (prior &&
              (row.configuration_revision < prior.configuration_revision ||
                row.provider !== prior.provider ||
                (prior.upstream_account_id &&
                  row.upstream_account_id !== prior.upstream_account_id) ||
                (row.configuration_revision === prior.configuration_revision &&
                  (row.state !== prior.state ||
                    row.configured !== prior.configured)))) ||
            (receipt?.sourceId === row.source_id &&
              (row.configuration_revision < receipt.configurationRevision ||
                (row.configuration_revision === receipt.configurationRevision &&
                  row.state !== receipt.state)))
          )
            throw Error(
              "Source state changed. Refresh sources and review again.",
            );
          unique.set(row.source_id, row);
        }
        for (const row of unique.values()) {
          floors.current.set(row.source_id, row);
          const receipt = intentRef.current?.receipt;
          const prior = receiptFloors.current.get(row.source_id);
          if (
            receipt?.sourceId === row.source_id &&
            (!prior ||
              receipt.configurationRevision > prior.configurationRevision)
          )
            receiptFloors.current.set(row.source_id, receipt);
        }
        setSources((old) =>
          reset
            ? [...unique.values()]
            : [
                ...new Map(
                  [...old, ...unique.values()].map((row) => [
                    row.source_id,
                    row,
                  ]),
                ).values(),
              ],
        );
        setSourceCursor(result.nextCursor);
        setAccessDenied(false);
        setListPhase("ready");
        setLastRead(sequence);
      } catch (error) {
        if (valid()) {
          setListPhase("error");
          setLastRead(0);
          if (
            error instanceof ApiError &&
            (error.status === 403 || error.status === 404)
          ) {
            setSources([]);
            setSourceCursor(null);
            optionEpoch.current++;
            setAccessDenied(true);
            setMessage("");
            setOptions([]);
            setCursor(null);
            setAccount("");
            setListError(
              "Source access is unavailable. Refresh sources to try again.",
            );
            return;
          }
          setListError(
            error instanceof Error
              ? error.message
              : "Source settings unavailable",
          );
        }
      } finally {
        if (valid()) {
          readingRef.current = false;
          setReading(false);
        }
      }
    },
    [current],
  );
  useEffect(() => {
    live.current = true;
    if (enabled) void loadSources();
    return () => {
      live.current = false;
      readVersion.current++;
      readController.current?.abort();
      readController.current = null;
      readingRef.current = false;
    };
  }, [enabled, loadSources]);
  useEffect(() => {
    const epoch = ++optionEpoch.current;
    setOptions([]);
    setAccount("");
    setCursor(null);
    if (!canManage || accessDenied || optionsUnavailable) return;
    const controller = new AbortController();
    readSourcesRef
      .current<{ items: Option[]; nextCursor: string | null }>(
        `/api/workspaces/:workspaceId/performance/source-options?provider=${provider}`,
        { signal: controller.signal },
      )
      .then((result) => {
        if (
          current() &&
          !controller.signal.aborted &&
          epoch === optionEpoch.current
        ) {
          setOptions(
            result.items.filter((option) => option.provider === provider),
          );
          setCursor(result.nextCursor);
        }
      })
      .catch(() => {
        if (
          current() &&
          !controller.signal.aborted &&
          epoch === optionEpoch.current
        )
          setOptionsUnavailable(true);
      });
    return () => controller.abort();
  }, [provider, canManage, current, accessDenied, optionsUnavailable]);
  async function loadMore() {
    if (!current() || !cursor || busyRef.current || intentRef.current) return;
    const selectedProvider = provider,
      epoch = optionEpoch.current;
    setMessage("");
    busyRef.current = true;
    setBusy(true);
    try {
      const result = await readSourcesRef.current<{
        items: Option[];
        nextCursor: string | null;
      }>(
        `/api/workspaces/:workspaceId/performance/source-options?provider=${selectedProvider}&cursor=${encodeURIComponent(cursor)}`,
      );
      if (
        !current() ||
        epoch !== optionEpoch.current ||
        providerRef.current !== selectedProvider
      )
        return;
      setOptions((old) => [
        ...new Map(
          [
            ...old,
            ...result.items.filter(
              (option) => option.provider === selectedProvider,
            ),
          ].map((option) => [option.accountId, option]),
        ).values(),
      ]);
      setCursor(result.nextCursor);
    } catch (error) {
      if (!current() || epoch !== optionEpoch.current) return;
      if (
        error instanceof ApiError &&
        (error.status === 403 || error.status === 404)
      ) {
        setOptionsUnavailable(true);
        setOptions([]);
        setCursor(null);
        setAccount("");
      } else
        setMessage("Could not load more accounts. Try More accounts again.");
    } finally {
      if (current()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  async function refreshMeta() {
    if (
      !canManage ||
      !current() ||
      busyRef.current ||
      (intentRef.current &&
        (intentRef.current.phase !== "refused" ||
          intentRef.current.provider !== "meta" ||
          intentRef.current.accountId !== account)) ||
      provider !== "meta" ||
      !account
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setMessage("");
    if (accessNotice?.identity === identity) accessNotice = null;
    const sameAccount = () =>
      current() &&
      providerRef.current === "meta" &&
      accountRef.current === account;
    try {
      const response = metadataSchema.safeParse(
        await requestRef.current<unknown>(
          `/api/advertising/:workspaceId/accounts/${encodeURIComponent(account)}/metrics-metadata`,
          { method: "POST", body: "{}" },
        ),
      );
      if (!sameAccount()) return;
      if (!response.success || response.data.accountId !== account) {
        setMessage(
          "We could not verify the selected Meta account. Refresh its metadata again.",
        );
        return;
      }
      setMessage(
        response.data.availability === "available"
          ? "Account metadata verified. Configure Analytics to use this account."
          : "This Meta account is unavailable. Check account access before configuring Analytics.",
      );
    } catch (error) {
      if (sameAccount())
        setMessage(
          error instanceof Error
            ? error.message
            : "Account metadata refresh failed",
        );
    } finally {
      if (current()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  async function send(original: Intent) {
    if (
      !canManage ||
      !current() ||
      busyRef.current ||
      intentRef.current?.token !== original.token
    )
      return;
    busyRef.current = true;
    setBusy(true);
    invalidateRead();
    setCommandError("");
    updateIntent({ ...original, phase: "pending" });
    try {
      const parsed = receiptSchema.safeParse(
        await requestRef.current<unknown>(original.path, {
          method: original.method,
          body: original.body,
          headers: { "Idempotency-Key": original.key },
        }),
      );
      if (!current() || intentRef.current?.token !== original.token) return;
      if (!parsed.success)
        throw Error(
          "Source receipt could not be verified. Retry the original command.",
        );
      const receipt = parsed.data;
      if (
        receipt.state !== original.state ||
        (original.sourceId && receipt.sourceId !== original.sourceId) ||
        (original.expectedRevision !== undefined &&
          receipt.configurationRevision !== original.expectedRevision + 1)
      )
        throw Error(
          "Source receipt could not be verified. Retry the original command.",
        );
      const previousReceipt = receiptFloors.current.get(receipt.sourceId);
      if (
        original.method === "PUT" &&
        (!previousReceipt ||
          receipt.configurationRevision > previousReceipt.configurationRevision)
      )
        receiptFloors.current.set(receipt.sourceId, receipt);
      invalidateRead();
      updateIntent({
        ...original,
        phase: "acknowledged",
        receipt,
        minimumRead: readSequence.current + 1,
      });
      await loadSources();
    } catch (error) {
      if (
        knownAnalyticsDenial(error, original) &&
        accessNotice?.identity === identity &&
        accessNotice.sequence === original.sequence
      ) {
        const actual = workspaceRef.current.current();
        if (
          actual.status === "ready" &&
          (actual.actor?.id !== expected.current[0] ||
            actual.selectedWorkspace?.id !== expected.current[1] ||
            actual.selectedWorkspace?.role !== "owner")
        )
          accessNotice = null;
        else {
          accessNotice.denied = true;
          accessNotice.createdAt = Date.now();
        }
      }
      if (!current() || intentRef.current?.token !== original.token) return;
      const status =
        error && typeof error === "object" && "status" in error
          ? Number(error.status)
          : 0;
      invalidateRead();
      updateIntent({
        ...original,
        phase:
          (status >= 400 && status < 500 && status !== 408) ||
          knownSetupRefusal(error, original)
            ? "refused"
            : "uncertain",
        minimumRead: readSequence.current + 1,
      });
      setCommandError(
        error instanceof Error ? error.message : "Source update failed",
      );
    } finally {
      if (current()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }
  async function mutate(
    source?: Source,
    state: "active" | "disabled" = "active",
  ) {
    if (
      !canManage ||
      !current() ||
      busyRef.current ||
      intentRef.current ||
      readingRef.current ||
      listPhase !== "ready" ||
      (source && state === "active" && !source.configured)
    )
      return;
    const selected = options.find(
      (option) => option.accountId === account && option.provider === provider,
    );
    if (
      !source &&
      (!selected || (provider === "youtube" && selected.state !== "connected"))
    )
      return;
    setMessage("");
    const sequence = ++commandSequence;
    accessNotice = {
      identity,
      session,
      generation: workspace.generation,
      sequence,
      createdAt: Date.now(),
      denied: false,
      rechecked: false,
    };
    const next: Intent = {
      token: {},
      sequence,
      key: crypto.randomUUID(),
      path: source
        ? `${sourcesPath}/${source.source_id}/configuration`
        : sourcesPath,
      method: source ? "PUT" : "POST",
      body: JSON.stringify(
        source
          ? { state, expectedCurrentRevision: source.configuration_revision }
          : { provider, upstreamAccountId: account },
      ),
      provider: source?.provider ?? provider,
      accountId: source ? (source.upstream_account_id ?? undefined) : account,
      sourceId: source?.source_id,
      expectedRevision: source?.configuration_revision,
      state,
      phase: "uncertain",
      minimumRead: readSequence.current + 1,
    };
    updateIntent(next);
    await send(next);
  }
  const fresh =
    listPhase === "ready" &&
    !reading &&
    (!intent || lastRead >= intent.minimumRead);
  const matches = sources.filter((source) =>
    intent?.receipt
      ? source.source_id === intent.receipt.sourceId
      : intent?.sourceId
        ? source.source_id === intent.sourceId
        : source.provider === intent?.provider &&
          source.upstream_account_id === intent?.accountId,
  );
  const exactSource = intent?.receipt?.sourceId ?? intent?.sourceId;
  const observed =
    fresh && matches.length === 1 && (exactSource || sourceCursor === null)
      ? matches[0]
      : null;
  const reviewable =
    !!intent &&
    intent.phase !== "pending" &&
    intent.phase !== "uncertain" &&
    fresh &&
    (!!observed || sourceCursor === null);
  const locked = busy || !!intent;
  const metadataLocked =
    busy ||
    (!!intent &&
      (intent.phase !== "refused" ||
        intent.provider !== "meta" ||
        intent.accountId !== account));
  const notice =
    canManage &&
    accessNotice?.identity === identity &&
    accessNotice.denied &&
    accessNotice.rechecked &&
    Date.now() - accessNotice.createdAt <= noticeTtl
      ? accessNotice
      : null;
  return (
    <section
      className="surface section-space"
      aria-labelledby="metrics-source-title"
    >
      <h2 id="metrics-source-title">Analytics sources</h2>
      <p>
        Configure a connected account before fetching metrics. YouTube requires
        read-only Analytics permission; reconnect in{" "}
        <Link href="/settings/integrations">Connections</Link> to approve
        additional access. Meta also requires current verified account metadata
        and the configured provider policy.
      </p>
      {notice && (
        <section aria-label="Analytics access notice">
          <p>
            Analytics access was unavailable for the last source command. Review
            access before configuring sources.
          </p>
          <button
            type="button"
            onClick={() => {
              if (current() && accessNotice === notice) {
                accessNotice = null;
                setNoticeRevision((value) => value + 1);
              }
            }}
          >
            Dismiss access notice
          </button>
        </section>
      )}
      {canManage && (
        <div className="form-row">
          <label>
            Provider
            <select
              value={provider}
              disabled={locked}
              onChange={(event) => {
                setMessage("");
                setAccount("");
                setOptionsUnavailable(false);
                setProvider(event.target.value as "youtube" | "meta");
              }}
            >
              <option value="youtube">YouTube</option>
              <option value="meta">Meta Ads</option>
            </select>
          </label>
          <label>
            Connected account
            <select
              value={account}
              disabled={locked}
              onChange={(event) => {
                setMessage("");
                setAccount(event.target.value);
              }}
            >
              <option value="">Choose account</option>
              {options.map((option) => (
                <option
                  key={option.accountId}
                  value={option.accountId}
                  disabled={
                    option.provider === "youtube" &&
                    option.state !== "connected"
                  }
                >
                  {option.label} · {option.state}
                </option>
              ))}
            </select>
          </label>
          {provider === "meta" && (
            <button
              type="button"
              disabled={metadataLocked || !account}
              onClick={() => void refreshMeta()}
            >
              Refresh Meta account metadata
            </button>
          )}
          <button
            type="button"
            disabled={locked || !account || listPhase !== "ready" || reading}
            onClick={() => void mutate()}
          >
            Configure Analytics
          </button>
          {cursor && (
            <button
              type="button"
              disabled={locked}
              onClick={() => void loadMore()}
            >
              More accounts
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        disabled={reading || intent?.phase === "pending" || !enabled}
        onClick={() => {
          setOptionsUnavailable(false);
          void loadSources();
        }}
      >
        Refresh sources
      </button>
      {!enabled && (
        <p>Source settings are unavailable. Sign in and select a workspace.</p>
      )}
      {enabled && listPhase === "loading" && (
        <p role="status">Loading Analytics sources…</p>
      )}
      {listError && <p role="alert">{listError}</p>}
      {canManage && optionsUnavailable && !accessDenied && (
        <p role="status">
          Account choices are unavailable. Refresh sources to try again.
        </p>
      )}
      {intent && (
        <section aria-label="Source command recovery">
          <p>
            {intent.provider} ·{" "}
            {intent.sourceId ? `Source ${intent.sourceId}` : "New source"} ·{" "}
            {intent.accountId
              ? `Account ${intent.accountId}`
              : "Unconfigured account"}
          </p>
          <p>
            Requested {intent.state} source
            {intent.expectedRevision !== undefined
              ? ` from revision ${intent.expectedRevision}`
              : ""}
            .
          </p>
          <p>
            {intent.phase === "pending"
              ? "Sending the original source command…"
              : intent.phase === "uncertain"
                ? "The source command outcome is uncertain. Retry the original command or refresh sources."
                : intent.phase === "refused"
                  ? "Source command refused. Refresh sources and review current state."
                  : "Original source command completed. Review current source state."}
          </p>
          {intent.phase === "uncertain" && (
            <button
              type="button"
              disabled={busy || !canManage}
              onClick={() => void send(intent)}
            >
              Retry original source command
            </button>
          )}
          {observed ? (
            <p>
              Current source is {observed.state} at revision{" "}
              {observed.configuration_revision}.
            </p>
          ) : (
            <p>
              {fresh
                ? matches.length > 1
                  ? "Multiple current sources match this account. Review their source IDs before another command."
                  : matches.length === 1
                    ? "One account match so far. Load more sources to check for other matches."
                    : sourceCursor
                      ? "Source has not been found in the loaded pages."
                      : "Source was not found in the current results."
                : "Current source state is unverified."}
            </p>
          )}
          {(intent.phase === "acknowledged" || intent.phase === "refused") && (
            <button
              type="button"
              disabled={!reviewable}
              onClick={() => {
                if (current() && reviewable) {
                  if (
                    accessNotice?.identity === identity &&
                    accessNotice.sequence === intent.sequence
                  )
                    accessNotice = null;
                  updateIntent(null);
                  setCommandError("");
                }
              }}
            >
              Complete source review
            </button>
          )}
        </section>
      )}
      {sources.length === 0 && listPhase === "ready" ? (
        <p>
          {sourceCursor
            ? "No Analytics sources in the loaded page. Load more sources to continue."
            : "No Analytics source is configured. Metrics remain unavailable until a source is verified and fetched."}
        </p>
      ) : (
        <ul>
          {sources.map((source) => (
            <li key={source.source_id}>
              {source.provider} ·{" "}
              {options.find(
                (option) =>
                  option.provider === source.provider &&
                  option.accountId === source.upstream_account_id,
              )?.label ??
                source.upstream_account_id?.slice(0, 8) ??
                source.source_id.slice(0, 8)}{" "}
              ·{" "}
              {fresh
                ? source.configured
                  ? source.state
                  : "unconfigured"
                : "Current state unverified"}{" "}
              · revision {source.configuration_revision}
              {canManage && (
                <>
                  {" "}
                  · Source <code>{source.source_id}</code>{" "}
                  <button
                    type="button"
                    disabled={locked || !fresh || !source.configured}
                    onClick={() => void mutate(source, "active")}
                  >
                    Verify configuration
                  </button>
                  <button
                    type="button"
                    disabled={locked || !fresh || source.state === "disabled"}
                    onClick={() => void mutate(source, "disabled")}
                  >
                    Disable source
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {sourceCursor && (
        <button
          type="button"
          disabled={reading || intent?.phase === "pending"}
          onClick={() => void loadSources(false, sourceCursor)}
        >
          More sources
        </button>
      )}
      {commandError && <p role="alert">{commandError}</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
