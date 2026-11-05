"use client";

import type { LibraryReply } from "@/modules/chat/library";

export function LibraryAnswer({
  reply,
  messageId,
}: {
  reply: LibraryReply;
  messageId: string;
}) {
  const { answer } = reply;
  const anchor = (sourceId: string) => `library-${messageId}-${sourceId}`;
  return (
    <section aria-label="Post library answer">
      <p>
        <strong>{reply.workspaceName}</strong> ·{" "}
        {reply.purpose === "draft" ? "Draft inspired by posts" : "Post library"}
      </p>
      {reply.reusedSources && (
        <p>Uses the earlier sources in this conversation.</p>
      )}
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
            {reply.purpose === "draft"
              ? "Original draft inspired by the cited posts; this wording is not a quote. Check brand claims before publishing."
              : "Based on authors’ posts. Their claims have not been independently verified."}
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
              <small>
                Post {source.postId} · Revision {source.revisionId}
              </small>
            </details>
          ))}
        </>
      )}
      <small>
        Guido rechecks source access before using these posts in follow-up
        answers and drafts.
      </small>
    </section>
  );
}
