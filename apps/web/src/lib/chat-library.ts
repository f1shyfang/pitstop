import "server-only";
import { DatasetError } from "@repo/datasets";
import { type ChatLibrary, libraryReply } from "@/modules/chat/library";
import { datasetService } from "./dataset-composition";
import { primaryLibrary } from "./primary-library";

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
  query: string,
  previous?: ReturnType<typeof libraryReply>,
  purpose: "answer" | "draft" = "answer",
) {
  if (previous) {
    const workspace = libraries.find(
      (w) => String(w.id) === previous.workspaceId,
    );
    const platform = previous.answer.sources[0]?.platform;
    if (workspace && platform) return { workspace, platform };
  }
  const requested =
    purpose === "draft" &&
    !/\bfrom (?:the )?(?:linkedin|x|twitter)\b/i.test(question)
      ? undefined
      : /\blinkedin\b/i.test(question)
        ? "linkedin"
        : /\b(?:twitter|tweets?)\b|\bx posts?\b/i.test(question)
          ? "x"
          : undefined;
  const candidates = libraries.flatMap((workspace) =>
    platforms(workspace)
      .filter((platform) => !requested || platform === requested)
      .map((platform) => ({ workspace, platform })),
  );
  if (!candidates.length)
    throw new DatasetError(
      "LIBRARY_UNAVAILABLE",
      404,
      "No authorized library is available for that platform.",
    );
  const ranked = await Promise.all(
    candidates.map(async (candidate) => {
      const result = await service.search(user, {
        workspaceId: candidate.workspace.id,
        query,
        mode: "keyword",
        filters: { platform: candidate.platform },
        limit: 1,
      });
      const topics = Array.isArray(candidate.workspace.topics)
        ? candidate.workspace.topics
        : [];
      const words = ` ${question} ${query} `
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ");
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
      Number(b.workspace.id === primary?.id) -
        Number(a.workspace.id === primary?.id) ||
      Number(b.platform === "x") - Number(a.platform === "x"),
  );
  return ranked[0];
}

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
    const plannerWorkspace = primaryLibrary(libraries) ?? libraries[0];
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
    const { workspace, platform } = await selectLibrary(
      service,
      user,
      libraries,
      question,
      plan.query || question,
      plan.reusePrevious ? previous : undefined,
      plan.purpose,
    );
    const reuse =
      plan.reusePrevious &&
      previous &&
      previous.workspaceId === String(workspace.id) &&
      previous.answer.sources.length > 0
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
    const { workspace, platform } = await selectLibrary(
      service,
      user,
      libraries,
      question,
      question,
    );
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
