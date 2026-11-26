import type {
  InstagramPreflightStage,
  InstagramPublicationPhase,
} from "../application/instagram-publication-contract";
import type { PostOperation } from "./pilot-publication-repository";
export type InstagramPostOperation = PostOperation &
  Readonly<{
    protocol: "pilot_publishing_post_v3";
    provider: "instagram";
    policy_hash: string;
    instagram_review_id: string;
    provider_operation_id: string | null;
    instagram_container_outcome_id: string | null;
    instagram_media_outcome_id: string | null;
  }>;
export type InstagramPostPhase = Readonly<{
  id: string;
  kind: InstagramPublicationPhase;
  fence: number;
  requestDigest: string;
  preflightStage?: InstagramPreflightStage;
}>;
export type InstagramPublicObservation = Readonly<{
  kind: "instagram_public_observation";
}>;
export type InstagramOriginalPublicFact = Readonly<{
  containerId: string;
  mediaId: string;
  ownerId: string;
  hashtagId: string;
  mediaType: "VIDEO";
  mediaProductType: "REELS";
  isAiGenerated: true;
  pageOrdinal: number;
  observedAt: string;
}>;

export type InstagramDispatchObservation = Readonly<{
  kind: "instagram_dispatch_observation";
}>;
export type InstagramObservedResult =
  | Exclude<
      import("../application/instagram-publication-contract").InstagramPublicationOutcome,
      { kind: "public" } | { kind: "cancelled" } | { kind: "unsent" }
    >
  | Readonly<{ kind: "public_fact"; observation: InstagramPublicObservation }>;
