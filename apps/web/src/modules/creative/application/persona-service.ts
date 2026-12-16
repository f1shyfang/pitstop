import {
  decodeMediaCursor,
  deriveStablePersonaId,
  type MediaCursor,
  mediaPage,
} from "./media-service";

export type PersonaAttributes = {
  gender?: "Woman" | "Man" | "Non-binary";
  age?: number;
  source?: "generate" | "upload" | "gallery";
  details?: string;
};

export type Persona = {
  id: string;
  name: string;
  attributes: PersonaAttributes;
  baseMediaId: string | null;
  baseMediaVersion: number | null;
  baseReviewedAt: string | null;
  trainingStatus: "draft" | "quoted" | "training" | "ready" | "failed";
  version: number;
};

export type PrivateVerifiedMediaRef = {
  objectKey: string;
  objectVersion: string;
  checksumSha256: string;
  byteSize: number;
  mime: string;
};
export type VerifiedPersonaTrainingArtifact = {
  provider: "replicate";
  model: string;
  destination: string;
  trainedVersionId: string;
  sourceModelVersion: string;
  trainingPolicyVersion: string;
  personaId: string;
  personaVersion: number;
  baseMediaId: string;
  baseMediaVersion: number;
  artifact: PrivateVerifiedMediaRef;
  dataset: PrivateVerifiedMediaRef;
};
export type PersonaTrainingSource = {
  persona: Persona & { trainingJobId: string | null };
  baseMedia: {
    id: string;
    version: number;
    context: string;
    width: number;
    height: number;
    durationMs: number | null;
    checksumSha256: string;
    mime: string;
    byteSize: number;
    objectKey: string;
    storageVersion: string;
  };
};

export class PersonaNotFoundError extends Error {}
export class PersonaConflictError extends Error {}
export class PersonaValidationError extends Error {}

export interface PersonaRepository {
  create(input: {
    creationId?: string;
    workspaceId: string;
    actorId: string;
    name: string;
    attributes: PersonaAttributes;
  }): Promise<Persona & { replayed?: true }>;
  list(input: {
    workspaceId: string;
    limit: number;
    cursor?: MediaCursor;
  }): Promise<(Persona & MediaCursor)[]>;
  get(input: {
    workspaceId: string;
    personaId: string;
  }): Promise<Persona | null>;
  update(input: {
    workspaceId: string;
    actorId: string;
    personaId: string;
    expectedVersion: number;
    name: string;
    attributes: PersonaAttributes;
  }): Promise<Persona>;
  confirmBase(input: {
    workspaceId: string;
    actorId: string;
    personaId: string;
    expectedVersion: number;
    mediaId: string;
    mediaVersion: number;
  }): Promise<Persona>;
  archive(input: {
    workspaceId: string;
    personaId: string;
    expectedVersion: number;
  }): Promise<void>;
  getTrainingSource(input: {
    workspaceId: string;
    personaId: string;
    expectedVersion: number;
    baseMediaId: string;
    baseMediaVersion: number;
  }): Promise<PersonaTrainingSource | null>;
  markTrainingStarted(input: {
    workspaceId: string;
    personaId: string;
    expectedVersion: number;
    baseMediaId: string;
    baseMediaVersion: number;
    trainingJobId: string;
  }): Promise<{ version: number }>;
  markTrainingReady(input: {
    workspaceId: string;
    personaId: string;
    expectedVersion: number;
    baseMediaId: string;
    baseMediaVersion: number;
    trainingJobId: string;
    artifact: VerifiedPersonaTrainingArtifact;
  }): Promise<{ version: number }>;
  markTrainingFailed(input: {
    workspaceId: string;
    personaId: string;
    expectedVersion: number;
    baseMediaId: string;
    baseMediaVersion: number;
    trainingJobId: string;
    reasonCode: string;
  }): Promise<{ version: number }>;
}

function check(name: string, attributes: PersonaAttributes) {
  if (!name.trim() || name.trim().length > 200)
    throw new PersonaValidationError(
      "Persona name must contain 1 to 200 characters.",
    );
  if (
    attributes.age !== undefined &&
    (!Number.isInteger(attributes.age) ||
      attributes.age < 18 ||
      attributes.age > 60)
  ) {
    throw new PersonaValidationError("Persona age must be between 18 and 60.");
  }
  if (attributes.details !== undefined && attributes.details.length > 10_000)
    throw new PersonaValidationError("Persona details are too long.");
}

export function createPersonaService(repository: PersonaRepository) {
  return {
    async create(
      principal: { workspaceId: string; actorId: string },
      input: { name: string; attributes?: PersonaAttributes },
      key?: string,
    ) {
      const name = input.name.trim();
      const attributes = input.attributes ?? {};
      check(name, attributes);
      return repository.create({
        ...principal,
        ...(key
          ? {
              creationId: deriveStablePersonaId(
                principal.workspaceId,
                principal.actorId,
                key,
              ),
            }
          : {}),
        name,
        attributes,
      });
    },
    async get(principal: { workspaceId: string }, personaId: string) {
      const persona = await repository.get({
        workspaceId: principal.workspaceId,
        personaId,
      });
      if (!persona) throw new PersonaNotFoundError("Persona not found.");
      return persona;
    },
    async list(
      principal: { workspaceId: string },
      limit = 100,
      cursor?: string,
    ) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
        throw new PersonaValidationError(
          "List limit must be between 1 and 100.",
        );
      const rows = await repository.list({
        workspaceId: principal.workspaceId,
        limit: limit + 1,
        cursor: decodeMediaCursor(cursor),
      });
      const page = mediaPage(rows, limit);
      return {
        personas: page.items.map(
          ({ createdAt: _createdAt, ...persona }) => persona,
        ),
        nextCursor: page.nextCursor,
      };
    },
    async update(
      principal: { workspaceId: string; actorId: string },
      input: {
        personaId: string;
        expectedVersion: number;
        name: string;
        attributes: PersonaAttributes;
      },
    ) {
      if (
        !Number.isSafeInteger(input.expectedVersion) ||
        input.expectedVersion < 1
      )
        throw new PersonaValidationError(
          "A valid persona version is required.",
        );
      const name = input.name.trim();
      check(name, input.attributes);
      return repository.update({ ...principal, ...input, name });
    },
    async confirmBase(
      principal: { workspaceId: string; actorId: string },
      input: {
        personaId: string;
        expectedVersion: number;
        mediaId: string;
        mediaVersion: number;
      },
    ) {
      if (
        !Number.isSafeInteger(input.expectedVersion) ||
        input.expectedVersion < 1 ||
        !Number.isSafeInteger(input.mediaVersion) ||
        input.mediaVersion < 1
      ) {
        throw new PersonaValidationError(
          "Current persona and media versions are required.",
        );
      }
      return repository.confirmBase({ ...principal, ...input });
    },
    async archive(
      principal: { workspaceId: string },
      input: { personaId: string; expectedVersion: number },
    ) {
      if (
        !Number.isSafeInteger(input.expectedVersion) ||
        input.expectedVersion < 1
      )
        throw new PersonaValidationError(
          "A valid persona version is required.",
        );
      return repository.archive({
        workspaceId: principal.workspaceId,
        ...input,
      });
    },
    getTrainingAvailability() {
      return {
        available: false as const,
        reason:
          "Persona training is gated because its accounting rule is undefined; a verified training provider must also be configured.",
      };
    },
  };
}
