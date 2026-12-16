import {
  decodeMediaCursor,
  deriveStableMediaSetId,
  type MediaCursor,
  type MediaKind,
  mediaPage,
} from "./media-service";

export type MediaSetMember = {
  mediaId: string;
  mediaVersion: number;
  position: number;
};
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
  create(input: {
    creationId?: string;
    workspaceId: string;
    actorId: string;
    name: string;
    mediaType: MediaKind;
    members: MediaSetMember[];
  }): Promise<MediaSet & { replayed?: true }>;
  list(input: {
    workspaceId: string;
    limit: number;
    cursor?: MediaCursor;
  }): Promise<(MediaSet & MediaCursor)[]>;
  get(input: { workspaceId: string; setId: string }): Promise<MediaSet | null>;
  replaceMembers(input: {
    workspaceId: string;
    actorId: string;
    setId: string;
    expectedVersion: number;
    members: MediaSetMember[];
    name?: string;
  }): Promise<MediaSet>;
  archive(input: {
    workspaceId: string;
    setId: string;
    expectedVersion: number;
  }): Promise<void>;
}

function validate(input: { name?: string; members?: MediaSetMember[] }) {
  if (
    input.name !== undefined &&
    (!input.name.trim() || input.name.trim().length > 200)
  ) {
    throw new MediaSetValidationError(
      "Set name must contain 1 to 200 characters.",
    );
  }
  const members = input.members ?? [];
  if (
    members.length > 100 ||
    new Set(members.map((member) => member.mediaId)).size !== members.length ||
    members.some(
      (member, i) =>
        !/^[0-9a-f-]{36}$/i.test(member.mediaId) ||
        !Number.isSafeInteger(member.mediaVersion) ||
        member.mediaVersion < 1 ||
        member.position !== i,
    )
  ) {
    throw new MediaSetValidationError("Select up to 100 unique media items.");
  }
}

export function createMediaSetService(repository: MediaSetRepository) {
  return {
    async create(
      principal: { workspaceId: string; actorId: string },
      input: { name: string; mediaType: MediaKind; members: MediaSetMember[] },
      key?: string,
    ) {
      const name = input.name.trim();
      validate({ name, members: input.members });
      return repository.create({
        ...principal,
        ...(key
          ? {
              creationId: deriveStableMediaSetId(
                principal.workspaceId,
                principal.actorId,
                key.toLowerCase(),
              ),
            }
          : {}),
        name,
        mediaType: input.mediaType,
        members: input.members,
      });
    },
    async get(principal: { workspaceId: string }, setId: string) {
      const set = await repository.get({
        workspaceId: principal.workspaceId,
        setId,
      });
      if (!set) throw new MediaSetNotFoundError("Set not found.");
      return set;
    },
    async list(
      principal: { workspaceId: string },
      limit = 100,
      cursor?: string,
    ) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
        throw new MediaSetValidationError(
          "List limit must be between 1 and 100.",
        );
      const rows = await repository.list({
        workspaceId: principal.workspaceId,
        limit: limit + 1,
        cursor: decodeMediaCursor(cursor),
      });
      const page = mediaPage(rows, limit);
      return {
        sets: page.items.map(({ createdAt: _createdAt, ...set }) => set),
        nextCursor: page.nextCursor,
      };
    },
    async replaceMembers(
      principal: { workspaceId: string; actorId: string },
      input: {
        setId: string;
        expectedVersion: number;
        members: MediaSetMember[];
        name?: string;
      },
    ) {
      if (
        !Number.isSafeInteger(input.expectedVersion) ||
        input.expectedVersion < 1
      )
        throw new MediaSetValidationError("A valid set version is required.");
      if (input.name !== undefined) validate({ name: input.name });
      validate({ members: input.members });
      return repository.replaceMembers({
        ...principal,
        ...input,
        name: input.name?.trim(),
      });
    },
    async archive(
      principal: { workspaceId: string },
      input: { setId: string; expectedVersion: number },
    ) {
      if (
        !Number.isSafeInteger(input.expectedVersion) ||
        input.expectedVersion < 1
      )
        throw new MediaSetValidationError("A valid set version is required.");
      return repository.archive({
        workspaceId: principal.workspaceId,
        ...input,
      });
    },
  };
}
