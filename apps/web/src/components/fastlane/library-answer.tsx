"use client";

import { lazy, Suspense, useState } from "react";
import type { LibraryReply } from "@/modules/chat/library";

const ChatPostDrafting = lazy(() =>
  import("./chat-post-drafting").then((module) => ({
    default: module.ChatPostDrafting,
  })),
);

export function LibraryAnswer({
  reply,
  messageId,
  draftTopic = "",
}: {
  reply: LibraryReply;
  messageId: string;
  draftTopic?: string;
}) {
  const { answer } = reply;
  const [selectedSource, setSelectedSource] = useState<string | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  function selectSource(id: string | null) {
    if (id === selectedSource) return;
    if (
      draftDirty &&
      !window.confirm(
        "Discard your unsaved X post changes? Saved drafts will remain available.",
      )
    )
      return;
    setDraftDirty(false);
    setSelectedSource(id);
  }
  const source = answer.sources.find(
    (item) => item.sourceId === selectedSource,
  );
  const anchor = (sourceId: string) => `library-${messageId}-${sourceId}`;
  return (
    <section aria-label="Post library answer">
      <p>
        <strong>{reply.workspaceName}</strong> · Post library
      </p>
      {answer.status === "insufficient_evidence" ? (
        <p>
          I couldn’t find enough evidence in the approved posts. Try a more
          specific question.
        </p>
      ) : (
        answer.statements.map((statement) => (
          <p key={statement.text}>
            {statement.text}{" "}
            {[...new Set(statement.sourceIds)].map((sourceId) => (
              <a
                key={sourceId}
                href={`#${anchor(sourceId)}`}
                aria-label={`Read post source ${sourceId.slice(1)}`}
                onClick={() => {
                  const element = document.getElementById(anchor(sourceId));
                  if (element instanceof HTMLDetailsElement)
                    element.open = true;
                }}
              >
                [{sourceId.slice(1)}]
              </a>
            ))}
          </p>
        ))
      )}
      {answer.sources.length > 0 && (
        <>
          <p>
            Based on authors’ posts. Their claims have not been independently
            verified.
          </p>
          <h3>Sources</h3>
          {answer.sources.map((source) => (
            <details key={source.sourceId} id={anchor(source.sourceId)}>
              <summary>
                [{source.sourceId.slice(1)}] {source.author || "Unknown author"}{" "}
                · X post
              </summary>
              <p>{source.body}</p>
              {source.truncated && <p>Excerpt shown.</p>}
              <button
                type="button"
                className="button"
                aria-expanded={selectedSource === source.sourceId}
                onClick={() => selectSource(source.sourceId)}
              >
                Draft this format
              </button>
            </details>
          ))}
        </>
      )}
      {answer.sources.length > 0 && (
        <p>
          Choose a source above and select “Draft this format” to create three
          alternatives for your company here in chat.
        </p>
      )}
      {source && (
        <Suspense fallback={<p role="status">Opening X post drafting…</p>}>
          <ChatPostDrafting
            key={`${reply.workspaceId}:${source.postId}:${source.revisionId}`}
            datasetWorkspaceId={reply.workspaceId}
            source={source}
            initialTopic={draftTopic}
            onClose={() => selectSource(null)}
            onDirtyChange={setDraftDirty}
          />
        </Suspense>
      )}
      <small>Source access is checked when you reopen this conversation.</small>
    </section>
  );
}
