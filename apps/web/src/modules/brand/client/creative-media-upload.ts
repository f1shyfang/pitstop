import {
  type CreativeUploadContext,
  uploadCreativeMediaWithState,
} from "../../creative/client/media-upload";
import type { CreativeWorkspaceApi } from "../../creative/client/workspace-scope";
import type {
  BrandMediaUploadPort,
  ReadyBrandUpload,
} from "./media-upload-port";

type WorkspaceScope = {
  status: string;
  selectedWorkspace?: { id: string } | null;
  generation: number;
};

export function createBrandMediaUploadPort(input: {
  request: CreativeWorkspaceApi["request"];
  currentWorkspace: () => WorkspaceScope;
}): BrandMediaUploadPort {
  const readyByFile = new WeakMap<File, Map<string, ReadyBrandUpload>>();
  const intentScopes = new Map<string, object>();

  return {
    async uploadFiles({
      workspaceId,
      generation,
      purpose,
      files,
      signal,
      onProgress,
    }) {
      const current = () => {
        const workspace = input.currentWorkspace();
        return (
          !signal.aborted &&
          workspace.status === "ready" &&
          workspace.selectedWorkspace?.id === workspaceId &&
          workspace.generation === generation
        );
      };
      const assertCurrent = () => {
        if (!current())
          throw new DOMException("Workspace context changed.", "AbortError");
      };
      assertCurrent();
      const cacheScope = `${workspaceId}:${generation}:${purpose}`;
      const activeScopePrefix = `${workspaceId}:${generation}:`;
      for (const key of intentScopes.keys()) {
        if (!key.startsWith(activeScopePrefix)) intentScopes.delete(key);
      }
      let intentScope = intentScopes.get(cacheScope);
      if (!intentScope) {
        intentScope = {};
        intentScopes.set(cacheScope, intentScope);
      }
      const context: CreativeUploadContext =
        purpose === "product_image"
          ? "product_image"
          : purpose === "product_demo"
            ? "demo_video"
            : "pronunciation_audio";
      const api: CreativeWorkspaceApi = {
        request: (path, init) => input.request(path, { ...init, signal }),
        signal,
        isCurrent: current,
      };
      const ready: ReadyBrandUpload[] = [];

      for (let index = 0; index < files.length; index += 1) {
        assertCurrent();
        const file = files[index];
        if (!file) throw new Error("The selected upload is unavailable.");
        const cached = readyByFile.get(file)?.get(cacheScope);
        if (cached) {
          ready.push(cached);
          onProgress?.({
            phase: "checking",
            completedFiles: index + 1,
            totalFiles: files.length,
          });
          continue;
        }

        onProgress?.({
          phase: "uploading",
          completedFiles: index,
          totalFiles: files.length,
        });
        const state = await uploadCreativeMediaWithState(
          api,
          file,
          context,
          (uploadState) => {
            if (uploadState.status === "processing")
              onProgress?.({
                phase: "checking",
                completedFiles: index,
                totalFiles: files.length,
              });
            else if (uploadState.status === "uploading")
              onProgress?.({
                phase: "uploading",
                completedFiles: index,
                totalFiles: files.length,
              });
          },
          intentScope,
        );
        assertCurrent();
        if (state.status === "failed")
          throw new Error(
            `Creative could not verify this upload (${state.code}). The file was not attached.`,
          );
        if (state.status !== "ready" || state.asset.status !== "ready")
          throw new Error(
            "Creative has not verified this upload. The file was not attached.",
          );

        const result: ReadyBrandUpload = {
          assetId: state.asset.assetId,
          version: state.asset.version,
          name: file.name,
          mimeType: file.type,
        };
        const fileCache = readyByFile.get(file) ?? new Map();
        fileCache.set(cacheScope, result);
        readyByFile.set(file, fileCache);
        ready.push(result);
        onProgress?.({
          phase: "checking",
          completedFiles: index + 1,
          totalFiles: files.length,
        });
      }
      assertCurrent();
      return ready;
    },
  };
}
