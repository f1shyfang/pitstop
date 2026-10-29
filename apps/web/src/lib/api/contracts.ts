export type Role = "owner" | "member";
export type ErrorCode =
  | "UNAUTHENTICATED"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "VALIDATION_ERROR"
  | "CONFLICT"
  | "INVITATION_INVALID"
  | "RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "INTERNAL_ERROR";
export type ApiSuccess<T> = { data: T; meta: { requestId: string } };
export type ApiFailure = {
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    fields?: Record<string, string>;
  };
};
export type ApiResult<T> = ApiSuccess<T> | ApiFailure;
export type Page<T> = { items: T[]; nextCursor: string | null };
export type WorkspaceSummary = {
  id: string;
  name: string;
  role: Role;
  joinedAt: string;
};
export type ActorDto = {
  id: string;
  displayName: string | null;
  imageUrl: string | null;
  email: string | null;
  timezone: string;
  region: string | null;
};
export type BootstrapDto = {
  actor: ActorDto;
  workspaces: WorkspaceSummary[];
  selectedWorkspaceId: string | null;
  preferenceVersion: number;
  nextWorkspaceCursor: string | null;
};
export type WorkspacePreferencesDto = {
  language: string;
  notificationEmailEnabled: boolean;
  failedPosts: boolean;
  disclosureReview: boolean;
  version: number;
};
export type MemberPreferencesDto = {
  readyToReview: boolean;
  dailyDigest: boolean;
  urgentDecisions: boolean;
  unfinishedWork: boolean;
  usageCap: boolean;
  socialAccounts: boolean;
  version: number;
};
