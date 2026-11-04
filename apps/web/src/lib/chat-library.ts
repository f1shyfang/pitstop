import "server-only";
import { DatasetError } from "@repo/datasets";
import { type ChatLibrary, libraryReply } from "@/modules/chat/library";
import { datasetService } from "./dataset-composition";
import { primaryLibrary } from "./primary-library";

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
    const workspace = primaryLibrary(await service.workspaces(user));
    if (!workspace) return;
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
      String(workspace.id),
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
        platform: "x",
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
    const workspace = primaryLibrary(await service.workspaces(user));
    if (!workspace)
      throw new DatasetError(
        "LIBRARY_UNAVAILABLE",
        404,
        "No authorized post library is available. Ask your administrator to add one.",
      );
    return {
      workspaceId: String(workspace.id),
      workspaceName: String(workspace.name),
      answer: await service.answer(
        user,
        { workspaceId: workspace.id, question, platform: "x", mode: "hybrid" },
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
