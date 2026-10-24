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
  trainingStatus: "draft";
  version: number;
};

export class PersonaNotFoundError extends Error {}
export class PersonaConflictError extends Error {}
export class PersonaValidationError extends Error {}

export interface PersonaRepository {
  create(input: { workspaceId: string; actorId: string; name: string; attributes: PersonaAttributes }): Promise<Persona>;
  list(input: { workspaceId: string; limit: number }): Promise<Persona[]>;
  get(input: { workspaceId: string; personaId: string }): Promise<Persona | null>;
  update(input: { workspaceId: string; actorId: string; personaId: string; expectedVersion: number; name: string; attributes: PersonaAttributes }): Promise<Persona>;
  confirmBase(input: { workspaceId: string; actorId: string; personaId: string; expectedVersion: number; mediaId: string; mediaVersion: number }): Promise<Persona>;
}

function check(name: string, attributes: PersonaAttributes) {
  if (!name.trim() || name.trim().length > 200) throw new PersonaValidationError("Persona name must contain 1 to 200 characters.");
  if (attributes.age !== undefined && (!Number.isInteger(attributes.age) || attributes.age < 18 || attributes.age > 60)) {
    throw new PersonaValidationError("Persona age must be between 18 and 60.");
  }
  if (attributes.details !== undefined && attributes.details.length > 10_000) throw new PersonaValidationError("Persona details are too long.");
}

export function createPersonaService(repository: PersonaRepository) {
  return {
    async create(principal: { workspaceId: string; actorId: string }, input: { name: string; attributes?: PersonaAttributes }) {
      const name = input.name.trim();
      const attributes = input.attributes ?? {};
      check(name, attributes);
      return repository.create({ ...principal, name, attributes });
    },
    async get(principal: { workspaceId: string }, personaId: string) {
      const persona = await repository.get({ workspaceId: principal.workspaceId, personaId });
      if (!persona) throw new PersonaNotFoundError("Persona not found.");
      return persona;
    },
    async list(principal: { workspaceId: string }, limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new PersonaValidationError("List limit must be between 1 and 100.");
      return repository.list({ workspaceId: principal.workspaceId, limit });
    },
    async update(principal: { workspaceId: string; actorId: string }, input: { personaId: string; expectedVersion: number; name: string; attributes: PersonaAttributes }) {
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new PersonaValidationError("A valid persona version is required.");
      const name = input.name.trim();
      check(name, input.attributes);
      return repository.update({ ...principal, ...input, name });
    },
    async confirmBase(principal: { workspaceId: string; actorId: string }, input: { personaId: string; expectedVersion: number; mediaId: string; mediaVersion: number }) {
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1 || !Number.isSafeInteger(input.mediaVersion) || input.mediaVersion < 1) {
        throw new PersonaValidationError("Current persona and media versions are required.");
      }
      return repository.confirmBase({ ...principal, ...input });
    },
    getTrainingAvailability() {
      return { available: false as const, reason: "Persona training is unavailable until a verified training provider is configured." };
    },
  };
}
