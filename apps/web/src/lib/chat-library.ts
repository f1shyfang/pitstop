import "server-only";
import { DatasetError } from "@repo/datasets";
import type { ChatLibrary } from "@/modules/chat/library";
import { datasetService } from "./dataset-composition";

export const chatLibrary: ChatLibrary = {
  async answer(user, question, signal) {
    const service = datasetService();
    const workspace = (await service.workspaces(user)).find(
      (w) => w.has_corpus,
    );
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
