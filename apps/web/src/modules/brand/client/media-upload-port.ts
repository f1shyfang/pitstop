/**
 * Injection point for Creative's browser upload/probe flow. Implementations
 * must resolve only with workspace-scoped assets that Creative has marked
 * ready; Brand never reads or persists file bytes itself.
 */
export type BrandMediaPurpose =
  | "product_image"
  | "product_demo"
  | "pronunciation";

export type ReadyBrandUpload = {
  assetId: string;
  version: string;
  name: string;
  mimeType: string;
};

export type BrandUploadProgress = {
  phase: "uploading" | "checking";
  completedFiles: number;
  totalFiles: number;
};

export type BrandMediaUploadPort = {
  uploadFiles(input: {
    workspaceId: string;
    generation: number;
    purpose: BrandMediaPurpose;
    files: File[];
    signal: AbortSignal;
    onProgress?: (progress: BrandUploadProgress) => void;
  }): Promise<ReadyBrandUpload[]>;
};
