export {
  identityAuditEvents,
  identityInvitationAttempts,
  identityInvitations,
  identityMemberPreferences,
  identityMemberships,
  identityOperations,
  identityPreferences,
  identityWorkspacePreferences,
  identityWorkspaces,
} from "@/modules/identity/infrastructure/schema";
export { users } from "@/modules/users/infrastructure/schema";

// This is the shared Drizzle schema for AppDb/AppTx and migration generation.
// Keep the domain tables in this explicit union so ordinary `db:generate`
// sees the same declarations as the application database client.
export * from "@/modules/advertising/infrastructure/schema";
export * from "@/modules/billing/infrastructure/schema";
export * from "@/modules/brand/infrastructure/media-schema";
export * from "@/modules/brand/infrastructure/schema";
export * from "@/modules/creative/infrastructure/schema";
export * from "@/modules/intelligence/infrastructure/schema";
export * from "@/modules/performance/infrastructure/schema";
export * from "@/modules/planning/infrastructure/schema";
export * from "@/modules/provisioning/infrastructure/schema";
export * from "@/modules/publishing/infrastructure/schema";
