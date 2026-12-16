export type UserId = string & { readonly __brand: "UserId" };
export type WorkspaceId = string & { readonly __brand: "WorkspaceId" };
export const userId = (value: string) => value as UserId;
export const workspaceId = (value: string) => value as WorkspaceId;
