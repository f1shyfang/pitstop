import "server-only";
import { DatasetError } from "@repo/datasets";
import { datasetService } from "./dataset-composition";

export async function relayUsage(user: string) {
  try {
    const service = datasetService();
    const workspace = (await service.workspaces(user)).find(
      (w) => w.has_corpus,
    );
    if (!workspace) return null;
    return {
      ...(await service.usage(user, String(workspace.id))),
      workspaceName: String(workspace.name),
    };
  } catch (error) {
    if (error instanceof DatasetError && error.code === "DATASETS_DISABLED")
      return null;
    throw error;
  }
}
