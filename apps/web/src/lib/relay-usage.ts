import "server-only";
import { DatasetError } from "@repo/datasets";
import { cookies } from "next/headers";
import { datasetService } from "./dataset-composition";
import { primaryLibrary } from "./primary-library";

const usageCookie = "relay-library";

export async function rememberRelayLibrary(user: string, workspaceId: string) {
  (await cookies()).set(usageCookie, `${user}:${workspaceId}`, {
    path: "/api/chat",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
}

export async function relayUsage(user: string) {
  try {
    const service = datasetService();
    const workspaces = await service.workspaces(user);
    const remembered = (await cookies()).get(usageCookie)?.value;
    const workspace =
      workspaces.find(
        (candidate) =>
          candidate.has_corpus && remembered === `${user}:${candidate.id}`,
      ) ?? primaryLibrary(workspaces);
    if (!workspace) return null;
    return {
      ...(await service.usage(user, String(workspace.id))),
      workspaceName: String(workspace.name),
    };
  } catch (error) {
    if (
      error instanceof DatasetError &&
      ["DATASETS_DISABLED", "NOT_FOUND", "FORBIDDEN"].includes(error.code)
    )
      return null;
    throw error;
  }
}
