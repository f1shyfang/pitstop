import type { MediaKind } from "./media-service";

export type MediaSetMember = { mediaId: string; mediaVersion: number; position: number };
export type MediaSet = {
  id: string;
  name: string;
  mediaType: MediaKind;
  version: number;
  members: MediaSetMember[];
};

export class MediaSetNotFoundError extends Error {}
export class MediaSetConflictError extends Error {}
export class MediaSetValidationError extends Error {}

export interface MediaSetRepository {
  create(input: { workspaceId: string; actorId: string; name: string; mediaType: MediaKind; mediaIds: string[] }): Promise<MediaSet>;
  list(input: { workspaceId: string; limit: number }): Promise<MediaSet[]>;
  get(input: { workspaceId: string; setId: string }): Promise<MediaSet | null>;
  replaceMembers(input: { workspaceId: string; actorId: string; setId: string; expectedVersion: number; mediaIds: string[] }): Promise<MediaSet>;
}

function validate(input: { name?: string; mediaIds: string[] }) {
  if (input.name !== undefined && (!input.name.trim() || input.name.trim().length > 200)) {
    throw new MediaSetValidationError("Set name must contain 1 to 200 characters.");
  }
  if (input.mediaIds.length > 100 || new Set(input.mediaIds).size !== input.mediaIds.length || input.mediaIds.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) {
    throw new MediaSetValidationError("Select up to 100 unique media items.");
  }
}

export function createMediaSetService(repository: MediaSetRepository) {
  return {
    async create(principal: { workspaceId: string; actorId: string }, input: { name: string; mediaType: MediaKind; mediaIds?: string[] }) {
      const name = input.name.trim();
      const mediaIds = input.mediaIds ?? [];
      validate({ name, mediaIds });
      return repository.create({ ...principal, name, mediaType: input.mediaType, mediaIds });
    },
    async get(principal: { workspaceId: string }, setId: string) {
      const set = await repository.get({ workspaceId: principal.workspaceId, setId });
      if (!set) throw new MediaSetNotFoundError("Set not found.");
      return set;
    },
    async list(principal: { workspaceId: string }, limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new MediaSetValidationError("List limit must be between 1 and 100.");
      return repository.list({ workspaceId: principal.workspaceId, limit });
    },
    async replaceMembers(principal: { workspaceId: string; actorId: string }, input: { setId: string; expectedVersion: number; mediaIds: string[] }) {
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new MediaSetValidationError("A valid set version is required.");
      validate({ mediaIds: input.mediaIds });
      return repository.replaceMembers({ ...principal, ...input });
    },
  };
}
