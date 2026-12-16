import "server-only";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import {
  createPilotPublishingConnectionFactory,
  derivePilotPublishingSessionBinding,
} from "@/modules/billing/infrastructure/pilot-publishing-connection-runtime";
import { createPilotOAuthRecoveryService } from "../application/pilot-oauth-recovery";
import { publishingKeyringFromEnvironment } from "./secrets";

export function createDefaultPilotOAuthRecoveryService() {
  return createPilotOAuthRecoveryService({
    withOwner: (actor, workspaceId, run) =>
      withWorkspaceMutation(actor, workspaceId, "owner", run),
    factory: createPilotPublishingConnectionFactory(),
    keyring: publishingKeyringFromEnvironment(),
    sessionBinding: derivePilotPublishingSessionBinding,
  });
}
