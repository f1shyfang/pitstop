"use client";

import type { Observation, Patterns, Role } from "@repo/datasets";
import type { AnalysisRecord } from "@repo/datasets/analysis";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "@/components/providers/workspace-provider";
import AnalysisEditor from "./analysis-editor";
import {
  type LibraryFilters,
  libraryQuery,
  libraryRequest,
  readLibraryFilters,
  saveLibraryFilters,
} from "./library-client";
import PostDrafting from "./post-drafting";
import styles from "./post-library.module.css";

export const funnelNames: Record<string, string> = {
  awareness: "Top of funnel",
  consideration: "Middle of funnel",
  conversion: "Bottom of funnel",
  unclear: "Unclear",
  unclassified: "Unclassified",
};
export const contentNames: Record<string, string> = {
  informative: "Informative",
  educational: "Educational",
  personal_anecdote: "Personal anecdote",
  opinion: "Opinion",
  case_study: "Case study",
  promotional: "Promotional",
  announcement: "Announcement",
  entertaining: "Entertaining",
  inspirational: "Inspirational",
  unclassified: "Unclassified",
};
export type LibraryPost = {
  id: string;
  revision_id: string;
  observed: Observation;
  patterns: Patterns | null;
  analysis: AnalysisRecord | null;
};
type LibraryResult = {
  schemaVersion: 1;
  items: LibraryPost[];
  total: number;
  page: number;
  pageSize: number;
  facets: {
    funnel: Record<string, number>;
    contentTypes: Record<string, number>;
  };
  allowance: { used: number; limit: number };
};

export default function PostLibrary({
  workspaceId,
  membershipRole,
}: {
  workspaceId: string;
  membershipRole: Role;
}) {
  const identity = useWorkspace();
  const [filters, setFilters] = useState(() =>
    readLibraryFilters(
      typeof window === "undefined" ? "" : window.location.search,
    ),
  );
  const [query, setQuery] = useState(filters.query);
  const [patternFilters, setPatternFilters] = useState({
    topic: filters.topic,
    audience: filters.audience,
    hook: filters.hook,
    format: filters.format,
    tone: filters.tone,
    narrative: filters.narrative,
    emotion: filters.emotion,
    cta: filters.cta,
    persuasion: filters.persuasion,
  });
  const [result, setResult] = useState<LibraryResult | null>(null);
  const [selected, setSelected] = useState<LibraryPost | null>(null);
  const [history, setHistory] = useState<
    Array<
      Pick<
        AnalysisRecord,
        "id" | "version" | "origin" | "actorId" | "createdAt"
      >
    >
  >([]);
  const selectedId = selected?.id;
  const [drafting, setDrafting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const detailRef = useRef<HTMLElement>(null);
  const curator = ["curator", "reviewer", "administrator"].includes(
    membershipRole,
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setSelected(null);
    setDrafting(false);
    saveLibraryFilters(filters, workspaceId);
    libraryRequest<LibraryResult>(
      `/api/datasets/library?${libraryQuery(filters, workspaceId)}`,
      { signal: controller.signal },
    )
      .then((data) => {
        if (!controller.signal.aborted) setResult(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setResult(null);
          setError(e.message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [filters, workspaceId]);

  useEffect(() => {
    if (selected) detailRef.current?.focus();
  }, [selected]);

  useEffect(() => {
    setHistory([]);
    if (!selectedId) return;
    const controller = new AbortController();
    libraryRequest<{ analysis?: AnalysisRecord; history?: typeof history }>(
      `/api/datasets/posts/${selectedId}/analysis`,
      { signal: controller.signal },
    )
      .then((value) => {
        if (controller.signal.aborted) return;
        setHistory(value.history ?? []);
        if (value.analysis)
          setSelected((current) =>
            current?.id === selectedId
              ? { ...current, analysis: value.analysis ?? current.analysis }
              : current,
          );
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(e.message);
          setSelected(null);
        }
      });
    return () => controller.abort();
  }, [selectedId]);

  function change(values: Partial<LibraryFilters>) {
    setFilters((f) => ({ ...f, ...values, page: values.page ?? 1 }));
  }
  async function backfill(postIds?: string[]) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await libraryRequest<{ queued: number }>(
        "/api/datasets/analyses",
        {
          method: "POST",
          body: JSON.stringify({
            workspaceId,
            ...(postIds ? { postIds } : {}),
          }),
        },
      );
      setNotice(
        result.queued > 0
          ? `${result.queued} analysis or indexing jobs queued. The worker uses the pilot allowance. Refresh to see completed results.`
          : "No new work queued. Posts may already be analyzed or queued, or may lack permission for model processing. Curators can add a manual analysis.",
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Analysis could not be queued.",
      );
    } finally {
      setBusy(false);
    }
  }
  function open(post: LibraryPost) {
    setSelected(post);
    setDrafting(false);
    setEditing(false);
  }

  return (
    <section className={styles.library} aria-label="Post library">
      <div className={styles.titleRow}>
        <div>
          <h2>Find a format. Make it yours.</h2>
          <p>
            Explore reviewed X posts, understand their structure and adapt an
            approach for your company.
          </p>
        </div>
        <div className={styles.tools}>
          <button
            type="button"
            onClick={() => setFilters((f) => ({ ...f }))}
            disabled={loading}
          >
            Refresh library
          </button>
          {curator && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void backfill()}
            >
              Analyze missing posts
            </button>
          )}
        </div>
      </div>
      <p className={styles.disclosure}>
        Classifications are interpretations of the source text. Engagement
        counters are observations, not predictions of how your post will
        perform.
      </p>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {result && (
        <>
          <fieldset className={styles.funnels}>
            <legend>Browse funnel stages</legend>
            <button
              type="button"
              aria-pressed={!filters.funnel}
              onClick={() => change({ funnel: "" })}
            >
              <span>All stages</span>
              <strong>
                {Object.values(result.facets.funnel).reduce((n, v) => n + v, 0)}
              </strong>
            </button>
            {Object.entries(funnelNames).map(([key, name]) => (
              <button
                type="button"
                key={key}
                aria-pressed={filters.funnel === key}
                onClick={() =>
                  change({ funnel: filters.funnel === key ? "" : key })
                }
              >
                <span>{name}</span>
                <strong>{result.facets.funnel[key] ?? 0}</strong>
              </button>
            ))}
          </fieldset>
          <fieldset className={styles.types}>
            <legend>Browse content types</legend>
            {Object.entries(contentNames).map(([key, name]) => (
              <button
                type="button"
                key={key}
                aria-pressed={filters.contentTypes.includes(key)}
                onClick={() =>
                  change({
                    contentTypes: filters.contentTypes.includes(key)
                      ? filters.contentTypes.filter((t) => t !== key)
                      : [...filters.contentTypes, key],
                  })
                }
              >
                {name} <span>{result.facets.contentTypes[key] ?? 0}</span>
              </button>
            ))}
          </fieldset>
        </>
      )}
      <form
        className={styles.search}
        onSubmit={(e) => {
          e.preventDefault();
          change({ query });
        }}
      >
        <label className={styles.searchText}>
          Search posts and patterns
          <input
            value={query}
            maxLength={2000}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="A practical lesson told through a personal story"
          />
        </label>
        <label>
          Search method
          <select
            value={filters.mode}
            onChange={(e) => change({ mode: e.target.value })}
          >
            <option value="keyword">Exact keywords</option>
            <option value="hybrid">Meaning + words</option>
            <option value="semantic">Meaning</option>
          </select>
        </label>
        <button type="submit" disabled={loading}>
          Search library
        </button>
      </form>
      <details className={styles.filters}>
        <summary>Filter existing creative patterns</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            change(patternFilters);
          }}
        >
          <div className={styles.filterFields}>
            {(
              [
                "topic",
                "audience",
                "hook",
                "format",
                "tone",
                "narrative",
                "emotion",
                "cta",
                "persuasion",
              ] as const
            ).map((name) => (
              <label key={name}>
                {name[0].toUpperCase() + name.slice(1)}
                <input
                  value={patternFilters[name]}
                  maxLength={300}
                  onChange={(e) =>
                    setPatternFilters({
                      ...patternFilters,
                      [name]: e.target.value,
                    })
                  }
                />
              </label>
            ))}
          </div>
          <button type="submit">Apply pattern filters</button>
        </form>
      </details>
      {(filters.funnel ||
        filters.contentTypes.length > 0 ||
        filters.query ||
        filters.topic ||
        filters.audience ||
        filters.hook ||
        filters.format ||
        filters.tone ||
        filters.narrative ||
        filters.emotion ||
        filters.cta ||
        filters.persuasion) && (
        <button
          type="button"
          className={styles.clear}
          onClick={() => {
            setQuery("");
            setPatternFilters({
              topic: "",
              audience: "",
              hook: "",
              format: "",
              tone: "",
              narrative: "",
              emotion: "",
              cta: "",
              persuasion: "",
            });
            setFilters(readLibraryFilters(""));
          }}
        >
          Clear filters
        </button>
      )}
      {loading ? (
        <p role="status">Loading posts…</p>
      ) : (
        result && (
          <>
            <p className={styles.resultsCount}>
              {result.total} matching {result.total === 1 ? "post" : "posts"}{" "}
              <span>
                · {Math.max(0, result.allowance.limit - result.allowance.used)}{" "}
                analysis calls remaining
              </span>
            </p>
            <div className={selected ? styles.withDetail : styles.singleColumn}>
              <section aria-label="Search results" className={styles.results}>
                {result.items.length === 0 && (
                  <div className={styles.empty}>
                    <h3>No posts match these filters</h3>
                    <p>
                      Try fewer categories or a different phrase. Only current,
                      eligible source posts appear here.
                    </p>
                  </div>
                )}
                {result.items.map((post) => (
                  <article
                    key={post.id}
                    className={styles.post}
                    aria-current={selected?.id === post.id ? "true" : undefined}
                  >
                    <div className={styles.postHeader}>
                      <strong>
                        {post.observed.author ?? "Unknown author"}
                      </strong>
                      <span>X</span>
                    </div>
                    <p className={styles.postBody}>{post.observed.body}</p>
                    <div className={styles.badges}>
                      {post.analysis ? (
                        <>
                          <span>
                            {funnelNames[post.analysis.payload.funnel.stage]}
                          </span>
                          {post.analysis.payload.contentTypes.length ? (
                            post.analysis.payload.contentTypes.map((t) => (
                              <span key={t.type}>{contentNames[t.type]}</span>
                            ))
                          ) : (
                            <span>Unclassified</span>
                          )}
                        </>
                      ) : (
                        <span>Analysis pending</span>
                      )}
                    </div>
                    <div className={styles.postFooter}>
                      <span>
                        {post.patterns?.format ??
                          post.patterns?.hook ??
                          "Creative example"}
                      </span>
                      <button type="button" onClick={() => open(post)}>
                        View breakdown
                      </button>
                    </div>
                  </article>
                ))}
                <nav
                  className={styles.pagination}
                  aria-label="Post result pages"
                >
                  <button
                    type="button"
                    disabled={filters.page <= 1}
                    onClick={() => change({ page: filters.page - 1 })}
                  >
                    Previous
                  </button>
                  <span>
                    Page {filters.page} of{" "}
                    {Math.max(1, Math.ceil(result.total / result.pageSize))}
                  </span>
                  <button
                    type="button"
                    disabled={filters.page * result.pageSize >= result.total}
                    onClick={() => change({ page: filters.page + 1 })}
                  >
                    Next
                  </button>
                </nav>
              </section>
              {selected && (
                <section
                  className={styles.detail}
                  tabIndex={-1}
                  ref={detailRef}
                  aria-label="Post breakdown"
                >
                  <div className={styles.titleRow}>
                    <h3>Inside this post</h3>
                    <button
                      type="button"
                      onClick={() => {
                        setSelected(null);
                        setDrafting(false);
                      }}
                    >
                      Close breakdown
                    </button>
                  </div>
                  <p className={styles.sourceBody}>{selected.observed.body}</p>
                  <dl className={styles.metrics}>
                    {selected.observed.metrics.map((m) => (
                      <div key={m.kind}>
                        <dt>{m.kind}</dt>
                        <dd>
                          {m.raw}{" "}
                          {m.precision !== "exact" && (
                            <small>({m.precision})</small>
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <p className={styles.disclosure}>
                    Observed source counters. Missing values are unknown.
                  </p>
                  {selected.analysis ? (
                    <>
                      <h4>
                        {funnelNames[selected.analysis.payload.funnel.stage]}
                      </h4>
                      <p>{selected.analysis.payload.funnel.explanation}</p>
                      {selected.analysis.payload.funnel.evidence.map((span) => (
                        <blockquote key={`${span.start}-${span.end}`}>
                          {span.quote}
                        </blockquote>
                      ))}
                      {selected.analysis.payload.contentTypes.map((type) => (
                        <div key={type.type}>
                          <h4>{contentNames[type.type]}</h4>
                          <p>{type.explanation}</p>
                          {type.evidence.map((span) => (
                            <blockquote key={`${span.start}-${span.end}`}>
                              {span.quote}
                            </blockquote>
                          ))}
                        </div>
                      ))}
                      <h4>Structure, in source order</h4>
                      <ol className={styles.sections}>
                        {selected.analysis.payload.sections.map((s) => (
                          <li key={s.id}>
                            <div>
                              <strong>
                                {s.role === "cta" ? "Call to action" : s.role}
                              </strong>
                              <span>{s.format}</span>
                            </div>
                            <blockquote>{s.quote}</blockquote>
                            <p>{s.purpose}</p>
                          </li>
                        ))}
                      </ol>
                      <p className={styles.disclosure}>
                        {selected.analysis.origin === "human"
                          ? "Curator-corrected interpretation"
                          : "Model interpretation"}{" "}
                        · analysis version {selected.analysis.version}
                      </p>
                      {history.length > 0 && (
                        <details className={styles.patterns}>
                          <summary>Interpretation history</summary>
                          <ol>
                            {history.map((item) => (
                              <li key={item.id}>
                                Version {item.version} ·{" "}
                                {item.origin === "human"
                                  ? `Corrected by ${item.actorId ?? "a curator"}`
                                  : "Model interpretation"}{" "}
                                · {new Date(item.createdAt).toLocaleString()}
                              </li>
                            ))}
                          </ol>
                        </details>
                      )}
                      {curator && (
                        <button
                          type="button"
                          onClick={() => setEditing((v) => !v)}
                        >
                          {editing
                            ? "Cancel correction"
                            : "Correct classifications"}
                        </button>
                      )}
                      {editing && (
                        <AnalysisEditor
                          key={selected.analysis.id}
                          post={{ ...selected, analysis: selected.analysis }}
                          onSaved={(analysis) => {
                            setSelected({ ...selected, analysis });
                            setResult((r) =>
                              r
                                ? {
                                    ...r,
                                    items: r.items.map((p) =>
                                      p.id === selected.id
                                        ? { ...p, analysis }
                                        : p,
                                    ),
                                  }
                                : r,
                            );
                            setEditing(false);
                            setHistory((items) => [
                              analysis,
                              ...items.filter(
                                (item) => item.id !== analysis.id,
                              ),
                            ]);
                            void libraryRequest<LibraryResult>(
                              `/api/datasets/library?${libraryQuery(filters, workspaceId)}`,
                            )
                              .then(setResult)
                              .catch((e) => setError(e.message));
                          }}
                        />
                      )}
                    </>
                  ) : (
                    <div className={styles.empty}>
                      <h4>This post needs a breakdown</h4>
                      <p>
                        The post is available to browse. Drafting will be
                        available after analysis is complete.
                      </p>
                      {curator && (
                        <div className={styles.tools}>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void backfill([selected.id])}
                          >
                            Analyze this post
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditing((value) => !value)}
                          >
                            {editing
                              ? "Cancel manual analysis"
                              : "Write a breakdown"}
                          </button>
                        </div>
                      )}
                      {curator && editing && (
                        <AnalysisEditor
                          post={selected}
                          onSaved={(analysis) => {
                            setSelected({ ...selected, analysis });
                            setEditing(false);
                            setHistory([analysis]);
                            void libraryRequest<LibraryResult>(
                              `/api/datasets/library?${libraryQuery(filters, workspaceId)}`,
                            )
                              .then(setResult)
                              .catch((e) => setError(e.message));
                          }}
                        />
                      )}
                    </div>
                  )}
                  {selected.patterns && (
                    <details className={styles.patterns}>
                      <summary>All creative patterns</summary>
                      <dl>
                        {Object.entries(selected.patterns).map(
                          ([name, value]) => (
                            <div key={name}>
                              <dt>{name}</dt>
                              <dd>{value ?? "Unknown"}</dd>
                            </div>
                          ),
                        )}
                      </dl>
                    </details>
                  )}
                  {selected.analysis && (
                    <button
                      className={styles.primary}
                      type="button"
                      onClick={() => setDrafting((v) => !v)}
                    >
                      {drafting
                        ? "Hide drafting workspace"
                        : "Draft for my company"}
                    </button>
                  )}
                  {drafting && (
                    <PostDrafting
                      key={`${identity.generation}:${identity.selectedWorkspace?.id}:${selected.id}:${selected.analysis?.id}`}
                      post={{ ...selected, analysis: selected.analysis }}
                      datasetWorkspaceId={workspaceId}
                    />
                  )}
                </section>
              )}
            </div>
          </>
        )
      )}
      {!selected && (
        <PostDrafting
          key={`saved:${identity.generation}:${identity.selectedWorkspace?.id}`}
          datasetWorkspaceId={workspaceId}
        />
      )}
    </section>
  );
}
