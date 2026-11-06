"use client";

import type { AnswerSource } from "@repo/datasets";
import type { AnalysisRecord } from "@repo/datasets/analysis";
import { useEffect, useState } from "react";
import { libraryRequest } from "@/components/datasets/library-client";
import PostDrafting from "@/components/datasets/post-drafting";
import type { LibraryPost } from "@/components/datasets/post-library";
import libraryStyles from "@/components/datasets/post-library.module.css";
import { useWorkspace } from "@/components/providers/workspace-provider";
import styles from "./chat-post-drafting.module.css";

export function ChatPostDrafting({
  source,
  datasetWorkspaceId,
  onClose,
  initialTopic = "",
  onDirtyChange,
}: {
  source: AnswerSource;
  datasetWorkspaceId: string;
  onClose: () => void;
  initialTopic?: string;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const identity = useWorkspace();
  const workspaceId = identity.selectedWorkspace?.id;
  const [retry, setRetry] = useState(0);
  const scope = `${retry}:${identity.generation}:${identity.selectedWorkspace?.id}:${datasetWorkspaceId}:${source.postId}:${source.revisionId}`;
  const [result, setResult] = useState<{
    scope: string;
    post?: LibraryPost;
    error?: string;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    if (identity.status !== "ready" || !workspaceId) return;
    void libraryRequest<{
      post: Omit<LibraryPost, "analysis"> & { workspace_id: string };
      analysis: AnalysisRecord | null;
    }>(`/api/datasets/posts/${source.postId}/analysis`, {
      signal: controller.signal,
    })
      .then(({ post, analysis }) => {
        if (controller.signal.aborted) return;
        if (
          post?.workspace_id !== datasetWorkspaceId ||
          post.id !== source.postId ||
          post.revision_id !== source.revisionId
        )
          throw new Error(
            "This reference has changed. Search the post library again and choose its current version.",
          );
        if (!analysis || analysis.revisionId !== post.revision_id)
          throw new Error(
            "This reference needs a structure breakdown before drafting. Choose another analyzed source or ask a library curator to analyze it.",
          );
        setResult({ scope, post: { ...post, analysis } });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setResult({
            scope,
            error:
              error instanceof Error
                ? error.message
                : "This reference could not be loaded. Try again.",
          });
      });
    return () => controller.abort();
  }, [
    scope,
    identity.status,
    workspaceId,
    source.postId,
    source.revisionId,
    datasetWorkspaceId,
  ]);

  const current = result?.scope === scope ? result : null;
  return (
    <section
      className={`${libraryStyles.library} ${styles.root}`}
      aria-label="X post drafting in chat"
    >
      <div className={styles.header}>
        <div>
          <h3>Draft an X post</h3>
          <p>
            Confirm your company context, then review three alternatives without
            leaving this conversation.
          </p>
        </div>
        <button type="button" onClick={onClose}>
          Close drafting
        </button>
      </div>
      {identity.status !== "ready" || !identity.selectedWorkspace ? (
        <p role="status">Choose a company workspace to draft an X post.</p>
      ) : current?.error ? (
        <div role="alert">
          <p>{current.error}</p>
          <button type="button" onClick={() => setRetry((value) => value + 1)}>
            Try loading reference again
          </button>
        </div>
      ) : current?.post ? (
        <>
          <details className={styles.reference} open>
            <summary>Reference · {source.author || "Unknown author"}</summary>
            <p>{current.post.observed.body}</p>
            <ol>
              {current.post.analysis?.payload.sections.map((section) => (
                <li key={section.id}>
                  <strong>{section.role}</strong> · {section.purpose}
                </li>
              ))}
            </ol>
          </details>
          <PostDrafting
            key={scope}
            post={current.post}
            datasetWorkspaceId={datasetWorkspaceId}
            initialTopic={initialTopic}
            onDirtyChange={onDirtyChange}
          />
        </>
      ) : (
        <p role="status">
          Checking reference access and loading its structure…
        </p>
      )}
    </section>
  );
}
