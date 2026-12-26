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
async function selectLibrary(
  service: ReturnType<typeof datasetService>,
  user: string,
  libraries: Library[],
  question: string,
  previous?: ReturnType<typeof libraryReply>,
) {
  const source = question.match(/\bfrom (?:the )?(linkedin|x|twitter)\b/i)?.[1];
  const destination =
    /\b(?:into|as|draft|write|compose|create) (?:an? )?(?:linkedin|x|twitter) posts?\b/gi;
  const sourceQuestion = question.replace(destination, "").trim();
  const platformText = source ?? sourceQuestion;
  const requested = /\blinkedin\b/i.test(platformText)
    ? "linkedin"
    : /\b(?:twitter|tweets?)\b|\bx posts?\b|^x$/i.test(platformText)
      ? "x"
      : undefined;
  const candidates = libraries.flatMap((workspace) =>
    platforms(workspace)
      .filter((platform) => !requested || platform === requested)
      .map((platform) => ({ workspace, platform })),
  );
  if (candidates.length <= 1) return candidates[0];
  const previousPlatform = previous?.answer.sources[0]?.platform;
  const isPrevious = (candidate: (typeof candidates)[number]) =>
    String(candidate.workspace.id) === previous?.workspaceId &&
    (!previousPlatform || candidate.platform === previousPlatform);
  if (
    !requested &&
    /^(?:turn|make|rewrite|summari[sz]e|shorten|expand) (?:it|that|this|those)\b/i.test(
      sourceQuestion,
    )
  ) {
    const prior = candidates.find(isPrevious);
    if (prior) return prior;
  }
  const words = ` ${sourceQuestion} `
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ");
  const ranked = await Promise.all(
    candidates.map(async (candidate) => {
      const result = await service.search(user, {
        workspaceId: candidate.workspace.id,
        query: sourceQuestion.slice(0, 2000),
        mode: "keyword",
        filters: { platform: candidate.platform },
        limit: 1,
      });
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
        rank: Number(result.items[0]?.keywordRank ?? 0) + (topicMatch ? 1 : 0),
      };
    }),
  );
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
    const selected = await selectLibrary(
      service,
      user,
      libraries,
      question,
      previous,
    );
    const plannerWorkspace = selected?.workspace ?? primaryLibrary(libraries);
    if (!plannerWorkspace) return;
    abort.throwIfAborted();
    await rememberRelayLibrary(user, String(plannerWorkspace.id));
    const plan = await service.planChat(
      user,
      String(plannerWorkspace.id),
      JSON.stringify({
        forcedLibrary:
          last?.parts.some(
            (p) => p.type === "text" && /^\/posts(?:\s|$)/i.test(p.text),
          ) ?? false,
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
    if (!selected) throw unavailable();
    const { workspace, platform } = selected;
    const reuse =
      plan.reusePrevious &&
      previous &&
      previous.workspaceId === String(workspace.id) &&
      previous.answer.sources[0]?.platform === platform
        ? await this.read(user, previous)
        : undefined;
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
    const selected = await selectLibrary(service, user, libraries, question);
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
