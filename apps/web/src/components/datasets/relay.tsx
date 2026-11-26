"use client";

import type { DatasetAnswer } from "@repo/datasets";
import { useEffect, useRef, useState } from "react";
import { GuidoAvatar } from "@/components/fastlane/ui";
import styles from "./workspace.module.css";

export default function DatasetRelay({
  workspaceId,
  defaultPlatform = "x",
}: {
  workspaceId: string;
  defaultPlatform?: "x" | "linkedin";
}) {
  const [question, setQuestion] = useState("");
  const [platform, setPlatform] = useState<string>(defaultPlatform);
  const [mode, setMode] = useState("hybrid");
  const [answer, setAnswer] = useState<DatasetAnswer | null>(null);
  const [asked, setAsked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
      request.current?.abort();
    },
    [],
  );

  async function ask() {
    if (!question.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const current = ++sequence.current;
    setBusy(true);
    setError("");
    setAnswer(null);
    setAsked(question.trim());
    try {
      const response = await fetch("/api/datasets/answers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, question, platform, mode }),
        signal: controller.signal,
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          result.error?.message ?? "Guido could not answer. Try again.",
        );
      if (current === sequence.current) setAnswer(result);
    } catch (cause) {
      if (current === sequence.current && !controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "Guido could not answer.",
        );
    } finally {
      if (current === sequence.current) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <section className={styles.relay} aria-labelledby="relay-heading">
      <div className={styles.relayIntro}>
        <div>
          <p className={styles.relayLabel}>YOUR POST LIBRARY</p>
          <h2 id="relay-heading">Ask Guido</h2>
          <p>
            Explore ideas in your approved posts. Every answer comes with
            sources you can read.
          </p>
        </div>
        <span className={styles.relayBadge}>Answers with evidence</span>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void ask();
        }}
      >
        <label htmlFor="relay-question">What would you like to find out?</label>
        <textarea
          id="relay-question"
          value={question}
          maxLength={2000}
          rows={3}
          required
          placeholder="What do the posts suggest about writing a strong opening?"
          onChange={(event) => setQuestion(event.target.value)}
          disabled={busy}
        />
        <div className={styles.relayControls}>
          <label>
            Posts from
            <select
              value={platform}
              onChange={(event) => {
                setPlatform(event.target.value);
                setAnswer(null);
                setAsked("");
              }}
              disabled={busy}
            >
              <option value="x">X</option>
              <option value="linkedin">LinkedIn</option>
            </select>
          </label>
          <label>
            Find sources by
            <select
              value={mode}
              onChange={(event) => setMode(event.target.value)}
              disabled={busy}
            >
              <option value="hybrid">Meaning + words</option>
              <option value="keyword">Exact keywords</option>
            </select>
          </label>
          <button
            type="submit"
            disabled={busy || !question.trim()}
            className={styles.relaySubmit}
          >
            Ask Guido
          </button>
          {busy && (
            <button
              type="button"
              onClick={() => {
                sequence.current++;
                request.current?.abort();
                request.current = null;
                setBusy(false);
                setError(
                  "Request stopped. Any AI work already started may count toward your allowance.",
                );
              }}
            >
              Stop
            </button>
          )}
        </div>
        <p className={styles.relayHint}>
          {mode === "hybrid"
            ? "Up to two AI calls per question."
            : "Up to one AI call per question. Use words that appear in the posts."}{" "}
          No automatic retries. Each question is answered independently.
        </p>
      </form>
      <div aria-live="polite" aria-busy={busy}>
        {busy && (
          <p role="status">Finding sources and preparing your answer…</p>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        {answer && (
          <div className={styles.relayAnswer}>
            <p className={styles.relayLabel}>YOU ASKED</p>
            <h3>{asked}</h3>
            <p
              className={styles.relayLabel}
              style={{ display: "flex", alignItems: "center", gap: 8 }}
            >
              <GuidoAvatar size={24} /> GUIDO
            </p>
            {answer.status === "insufficient_evidence" ? (
              <p>
                I couldn’t find enough evidence in the approved posts to answer
                that. Try a different question, switch the platform, or add and
                approve more posts.
              </p>
            ) : (
              <>
                {answer.statements.map((statement) => (
                  <p key={statement.text} className={styles.postBody}>
                    {statement.text}{" "}
                    {[...new Set(statement.sourceIds)].map((sourceId) => (
                      <a
                        key={sourceId}
                        href={`#relay-source-${sourceId}`}
                        className={styles.relayCitation}
                        aria-label={`Read source ${sourceId.slice(1)}`}
                        onClick={() => {
                          const source = document.getElementById(
                            `relay-source-${sourceId}`,
                          );
                          if (source instanceof HTMLDetailsElement)
                            source.open = true;
                        }}
                      >
                        [{sourceId.slice(1)}]
                      </a>
                    ))}
                  </p>
                ))}
                <p className={styles.relayHint}>
                  Based on authors’ posts. Their claims have not been
                  independently verified.
                </p>
                <h3>Sources</h3>
                {answer.sources.map((source) => (
                  <details
                    key={source.sourceId}
                    id={`relay-source-${source.sourceId}`}
                    className={styles.relaySource}
                  >
                    <summary>
                      <span>
                        [{source.sourceId.slice(1)}]{" "}
                        {source.author ?? "Unknown author"}
                      </span>
                      <span>
                        {source.platform === "x" ? "X" : "LinkedIn"} post
                      </span>
                    </summary>
                    <p className={styles.postBody}>{source.body}</p>
                    {source.truncated && (
                      <p className={styles.relayHint}>
                        Excerpt from a longer post.
                      </p>
                    )}
                    <small>
                      Post {source.postId} · Revision {source.revisionId}
                    </small>
                  </details>
                ))}
              </>
            )}
            {answer.usage && (
              <p className={styles.relayHint}>
                {answer.model} · {answer.usage.inputTokens.toLocaleString()}{" "}
                input tokens · {answer.usage.outputTokens.toLocaleString()}{" "}
                output tokens
              </p>
            )}
          </div>
        )}
        {!answer && !busy && !error && (
          <p className={styles.relayEmpty}>
            Start with a topic, a writing pattern, or an idea you want to
            compare. Guido uses only approved posts permitted for AI analysis.
          </p>
        )}
      </div>
    </section>
  );
}
