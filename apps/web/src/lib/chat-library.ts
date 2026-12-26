import "server-only";
import { DatasetError } from "@repo/datasets";
import { type ChatLibrary, libraryReply } from "@/modules/chat/library";
import { datasetService } from "./dataset-composition";
import { primaryLibrary } from "./primary-library";
import { rememberRelayLibrary } from "./relay-usage";

type Library = Record<string, unknown>;
function platforms(workspace: Library): Array<"x" | "linkedin"> {
  const values = Array.isArray(workspace.platforms)
    ? workspace.platforms.filter(
        (p): p is "x" | "linkedin" => p === "x" || p === "linkedin",
      )
    : [];
  return values.length
    ? values
    : [/linkedin/i.test(String(workspace.name)) ? "linkedin" : "x"];
}
// Bind the source in both "LinkedIn users" and "users of LinkedIn".
const sourceNoun =
  "posts?|users?|creators?|comments?|threads?|authors?|members?|contributors?|profiles?|discussions?|conversations?|repl(?:y|ies)|library|corpus";
const sourcePattern = new RegExp(
  [
    String.raw`\b(?:from|according\s+to|based\s+on|using|search|on|(?:${sourceNoun})\s+of)\s+(?:the\s+)?(linkedin|x|twitter)\b(?!-)`,
    String.raw`\b(linkedin|x|twitter)(?:[’']s)?\s+(?:${sourceNoun})\b`,
    String.raw`\btweets?\b`,
  ].join("|"),
  "i",
);

function routingIntent(question: string) {
  const instruction = question
    .replace(
      /^(?:please[,\s]+)?(?:(?:could|can|would|will)\s+you\s+)?(?:please[,\s]+)?/i,
      "",
    )
    .trim();
  // Only remove output destinations in writing instructions. Research
  // questions such as "How do founders write LinkedIn posts?" name a source.
  const sourceQuestion =
    /^(?:turn|make|rewrite|convert|transform|adapt|draft|write|compose|create|summari[sz]e)\b/i.test(
      instruction,
    )
      ? instruction
          .replace(
            /(?:\b(?:into|as)|^(?:draft|write|compose|create))\s+(?:[\w-]+\s+){0,4}?(?:(?:linkedin|x|twitter)\s+(?:posts?|repl(?:y|ies)|threads?|comments?|captions?|articles?|updates?|drafts?|messages?|tweets?)|tweets?)\b/gi,
            // "Draft a summary of LinkedIn posts" names an input library.
            (phrase) =>
              /\s(?:of|from|about|using|based|on|with|to|for)\s/i.test(phrase)
                ? phrase
                : " ",
          )
          .trim()
      : instruction;
  // Prefer the first attributed source or named collection. Later mentions
  // can belong to its topic ("LinkedIn posts about brands using X").
  const source = sourceQuestion.match(sourcePattern);
  const platform = source
    ? (source[1] ?? source[2] ?? "twitter")
    : sourceQuestion.match(/\b(?:linkedin|twitter)\b(?!-)|^x$/i)?.[0];
  const requested = platform
    ? platform.toLowerCase() === "linkedin"
      ? "linkedin"
      : "x"
    : undefined;
  const explicitSource =
    !!source ||
    /\b(?:posts?|library|corpus|search|sources?|citations?|comments?|threads?|discussions?)\b/i.test(
      sourceQuestion,
    );
  // A demonstrative alone can refer back. With a noun, require an
  // answer reference so "this week's layoffs" still gets topic ranking.
  const reference = instruction.match(
    /^(?:(?:turn|make|rewrite|convert|transform|adapt|summari[sz]e|shorten|expand|explain|elaborate)\s+(?:on\s+)?|tell me more about )([\s\S]+)$/i,
  )?.[1];
  const followUp =
    !!reference &&
    (/^it\b/i.test(reference) ||
      /^(?:that|this|those|these)(?:$|[.!?,:;]|\s+(?:into|as|in|for|with|without|using|to|again|further|more|shorter|longer)\b)/i.test(
        reference,
      ) ||
      /^(?:that|this|those|these|the|your)\s+(?:[\w-]+\s+){0,2}(?:answers?|points?|examples?|responses?|citations?|sources?|drafts?|posts?)\b/i.test(
        reference,
      ));
  return { sourceQuestion, requested, explicitSource, followUp };
}

// PostgreSQL's simple text search requires every word in a query. On a
// first-pass miss, compare a bounded set of content words across libraries.
function routingTerms(question: string) {
  const words = question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [
    ...new Set(
      words.filter(
        (word) =>
          word.length >= 3 &&
          !/^(?:the|and|for|from|with|about|what|when|where|why|who|how|does|did|are|was|were|can|could|would|you|your|please|find|show|tell|say|says|posts?|comments?|library|linkedin|twitter)$/.test(
            word,
          ),
      ),
    ),
  ].slice(0, 4);
}

async function selectLibrary(
  service: ReturnType<typeof datasetService>,
  user: string,
  libraries: Library[],
  { sourceQuestion, requested, followUp }: ReturnType<typeof routingIntent>,
  previous?: ReturnType<typeof libraryReply>,
) {
  const candidates = libraries.flatMap((workspace) =>
    platforms(workspace)
      .filter((platform) => !requested || platform === requested)
      .map((platform) => ({ workspace, platform })),
  );
  const previousPlatform = previous?.answer.sources[0]?.platform;
  const isPrevious = (candidate: (typeof candidates)[number]) =>
    String(candidate.workspace.id) === previous?.workspaceId &&
    (!previousPlatform || candidate.platform === previousPlatform);
  if (!requested && followUp && previous) return candidates.find(isPrevious);
  if (candidates.length <= 1) return candidates[0];
  const words = ` ${sourceQuestion} `
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ");
  async function probe(candidate: (typeof candidates)[number], query: string) {
    if (!query) return 0;
    const result = await service.search(user, {
      workspaceId: candidate.workspace.id,
      query,
      mode: "keyword",
      filters: { platform: candidate.platform },
      limit: 1,
    });
    return Number(result.items[0]?.keywordRank ?? 0);
  }
  const ranked = await Promise.all(
    candidates.map(async (candidate) => {
      const rank = await probe(candidate, sourceQuestion.slice(0, 2000));
      const topics = Array.isArray(candidate.workspace.topics)
        ? candidate.workspace.topics
        : [];
      const topicMatch = topics.some(
        (topic) =>
          typeof topic === "string" &&
          topic.trim().length >= 3 &&
          words.includes(
            ` ${topic
              .toLowerCase()
              .replace(/[^\p{L}\p{N}]+/gu, " ")
              .trim()} `,
          ),
      );
      return {
        ...candidate,
        rank: rank + (topicMatch ? 1 : 0),
      };
    }),
  );
  if (ranked.every(({ rank }) => rank === 0)) {
    const terms = routingTerms(sourceQuestion.slice(0, 2000));
    await Promise.all(
      ranked.map(async (candidate) => {
        for (const term of terms) {
          if (
            term !== sourceQuestion.toLowerCase() &&
            (await probe(candidate, term)) > 0
          )
            candidate.rank++;
        }
      }),
    );
  }
  const primary = primaryLibrary(libraries);
  ranked.sort(
    (a, b) =>
      b.rank - a.rank ||
      Number(isPrevious(b)) - Number(isPrevious(a)) ||
      Number(b.workspace.id === primary?.id) -
        Number(a.workspace.id === primary?.id) ||
      Number(b.platform === "x") - Number(a.platform === "x"),
  );
  return ranked[0];
}

const unavailable = () =>
  new DatasetError(
    "LIBRARY_UNAVAILABLE",
    404,
    "No authorized library is available for that platform.",
  );

export const chatLibrary: ChatLibrary = {
  async respond(user, messages, signal) {
    let service: ReturnType<typeof datasetService>;
    try {
      service = datasetService();
    } catch (error) {
      if (error instanceof DatasetError && error.code === "DATASETS_DISABLED")
        return;
      throw error;
    }
    const libraries = (await service.workspaces(user)).filter(
      (w) => w.has_corpus,
    );
    if (!libraries.length) return;
    const abort = AbortSignal.any([signal, AbortSignal.timeout(50000)]);
    const text = (message: (typeof messages)[number]) =>
      message.parts
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join("")
        .replace(/^\/posts\s*/i, "");
    const last = messages.at(-1);
    const question = last ? text(last).trim() : "";
    if (!question || question.length > 12000)
      throw new DatasetError(
        "INVALID_QUESTION",
        400,
        "Keep your message under 12,000 characters.",
      );
    const priorIndex = messages.findLastIndex((m) => m.role === "assistant");
    const previous =
      priorIndex >= 0 ? libraryReply(messages[priorIndex]) : undefined;
    const priorQuestion = messages
      .slice(0, priorIndex)
      .findLast((m) => m.role === "user");
    // Resolve the charge scope before the planner makes the first paid call.
    const forcedLibrary =
      last?.parts.some(
        (p) => p.type === "text" && /^\/posts(?:\s|$)/i.test(p.text),
      ) ?? false;
    const intent = routingIntent(question);
    const selected = await selectLibrary(
      service,
      user,
      libraries,
      intent,
      previous,
    );
    // A missing explicit source or a revoked follow-up must fail before the
    // first debit.
    if (
      !selected &&
      (!intent.requested || forcedLibrary || intent.explicitSource)
    )
      throw unavailable();
    // A bare mention may still get a general answer. Never synthesize from
    // a different platform if the planner asks for retrieval.
    const plannerWorkspace = selected?.workspace ?? primaryLibrary(libraries);
    if (!plannerWorkspace) throw unavailable();
    abort.throwIfAborted();
    await rememberRelayLibrary(user, String(plannerWorkspace.id));
    const plan = await service.planChat(
      user,
      String(plannerWorkspace.id),
      JSON.stringify({
        forcedLibrary,
        previousLibrary: previous
          ? {
              question: priorQuestion ? text(priorQuestion).slice(0, 1000) : "",
              purpose: previous.purpose ?? "answer",
            }
          : null,
        recentConversation: messages.slice(-4).map((m) => ({
          role: m.role,
          text: libraryReply(m)
            ? "[Cited library response; source content is rechecked if reused.]"
            : m === last
              ? question
              : text(m).slice(0, 500),
        })),
      }),
      abort,
    );
    if (plan.intent === "general")
      return { kind: "general", text: plan.response };
    if (!selected) throw unavailable();
    if (question.length > 2000)
      throw new DatasetError(
        "INVALID_QUESTION",
        400,
        "Keep library questions under 2,000 characters.",
      );
    if (
      plan.reusePrevious &&
      previous &&
      !libraries.some((library) => String(library.id) === previous.workspaceId)
    )
      throw new DatasetError(
        "LIBRARY_UNAVAILABLE",
        404,
        "The previous post library is no longer available.",
      );
    const { workspace, platform } = selected;
    const reuse =
      plan.reusePrevious &&
      previous &&
      previous.workspaceId === String(workspace.id) &&
      previous.answer.sources[0]?.platform === platform
        ? await this.read(user, previous)
        : undefined;
    // Do not silently turn requested citation reuse into a fresh search in
    // another paid workspace. An explicit source switch takes precedence.
    if (
      plan.reusePrevious &&
      previous?.answer.sources.length &&
      !intent.requested &&
      !reuse
    )
      throw unavailable();
    const context = {
      purpose: plan.purpose,
      ...(reuse
        ? {
            conversation: JSON.stringify({
              previousQuestion: priorQuestion
                ? text(priorQuestion).slice(0, 1000)
                : "",
              previousResponse: reuse.answer.statements
                .map((s) => s.text)
                .join("\n")
                .slice(0, 4000),
            }).slice(0, 6000),
          }
        : {}),
    };
    const answer = await service.answer(
      user,
      {
        workspaceId: workspace.id,
        question,
        platform,
        mode: reuse ? "keyword" : "hybrid",
      },
      abort,
      {
        query: plan.query,
        context,
        preferKeywords: true,
        ...(reuse
          ? {
              references: reuse.answer.sources.map((s) => ({
                postId: s.postId,
                revisionId: s.revisionId,
              })),
            }
          : {}),
      },
    );
    return {
      kind: "library",
      reply: {
        workspaceId: String(workspace.id),
        workspaceName: String(workspace.name),
        purpose: plan.purpose,
        reusedSources: !!reuse,
        answer,
      },
    };
  },
  async answer(user, question, signal) {
    const service = datasetService();
    const libraries = (await service.workspaces(user)).filter(
      (w) => w.has_corpus,
    );
    if (!libraries.length)
      throw new DatasetError(
        "LIBRARY_UNAVAILABLE",
        404,
        "No authorized post library is available. Ask your administrator to add one.",
      );
    const selected = await selectLibrary(
      service,
      user,
      libraries,
      routingIntent(question),
    );
    if (!selected) throw unavailable();
    const { workspace, platform } = selected;
    signal.throwIfAborted();
    await rememberRelayLibrary(user, String(workspace.id));
    return {
      workspaceId: String(workspace.id),
      workspaceName: String(workspace.name),
      answer: await service.answer(
        user,
        { workspaceId: workspace.id, question, platform, mode: "hybrid" },
        signal,
      ),
    };
  },
  async read(user, reply) {
    return {
      ...reply,
      answer: await datasetService().readAnswer(
        user,
        reply.workspaceId,
        reply.answer,
      ),
    };
  },
};
