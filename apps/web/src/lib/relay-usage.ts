import "server-only";
import { DatasetError } from "@repo/datasets";
import { datasetService } from "./dataset-composition";
import { primaryLibrary } from "./primary-library";

export async function relayUsage(user: string) {
  try {
    const service = datasetService();
    const workspace = primaryLibrary(await service.workspaces(user));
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
