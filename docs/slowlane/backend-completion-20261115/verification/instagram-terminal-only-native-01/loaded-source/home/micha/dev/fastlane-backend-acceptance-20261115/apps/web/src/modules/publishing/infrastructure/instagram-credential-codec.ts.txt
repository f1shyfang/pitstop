import { z } from "zod";
import type {
  CredentialPayload,
  LegacyCredentialPayload,
} from "../application/credential-payload";

const unique = (values: readonly string[]) =>
  new Set(values).size === values.length;
export const instagramFacebookLoginCredentialSchema = z.strictObject({
  protocol: z.literal("instagram_facebook_login_v1"),
  appId: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[A-Za-z0-9._-]+$/u),
  graphVersion: z.string().regex(/^v[1-9][0-9]{0,2}\.[0-9]{1,2}$/u),
  userAccessToken: z
    .string()
    .min(1)
    .max(8192)
    .regex(/^[\x21-\x7e]+$/u),
  facebookUserId: z.string().regex(/^[1-9][0-9]{0,63}$/u),
  userExpiresAt: z.iso.datetime({ offset: true }).nullable(),
  pageId: z.string().regex(/^[1-9][0-9]{0,63}$/u),
  pageTasks: z
    .array(
      z
        .string()
        .min(1)
        .max(64)
        .regex(/^[A-Z][A-Z_]*$/u),
    )
    .max(64)
    .refine(unique),
  professionalAccountId: z.string().regex(/^[1-9][0-9]{0,63}$/u),
  observedAt: z.iso.datetime({ offset: true }),
});
export const legacyCredentialPayloadSchema = z.strictObject({
  accessToken: z.string().min(1).max(16_384),
  refreshToken: z.string().max(16_384).nullable(),
  scopes: z
    .array(
      z
        .string()
        .min(1)
        .max(256)
        .refine((value) =>
          Array.from(value).every(
            (char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127,
          ),
        ),
    )
    .max(64)
    .refine(unique),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
});
export const credentialPayloadSchema = legacyCredentialPayloadSchema
  .extend({
    instagramFacebookLogin: instagramFacebookLoginCredentialSchema.optional(),
  })
  .superRefine((payload, context) => {
    if (
      payload.instagramFacebookLogin &&
      (payload.refreshToken !== null ||
        payload.expiresAt !== payload.instagramFacebookLogin.userExpiresAt)
    )
      context.addIssue({
        code: "custom",
        message: "Facebook Login expiry or refresh binding differs.",
      });
  });
export function parseCredentialPayload(value: unknown, provider: string) {
  const parsed = credentialPayloadSchema.safeParse(value);
  if (
    !parsed.success ||
    (parsed.data.instagramFacebookLogin && provider !== "instagram")
  )
    return null;
  return parsed.data;
}
export function instagramPublicationPrerequisite(
  payload: unknown,
  expected: {
    professionalAccountId: string;
    appId: string;
    graphVersion: string;
    now: Date;
  },
) {
  if (!Number.isFinite(expected.now.getTime()))
    return {
      state: "unavailable",
      reason: "facebook_user_expired_or_unverified",
    } as const;
  const parsed = parseCredentialPayload(payload, "instagram");
  if (!parsed?.instagramFacebookLogin)
    return {
      state: "unavailable",
      reason: "facebook_user_reconnect_required",
    } as const;
  const v = parsed.instagramFacebookLogin;
  if (
    v.professionalAccountId !== expected.professionalAccountId ||
    v.appId !== expected.appId ||
    v.graphVersion !== expected.graphVersion
  )
    return {
      state: "unavailable",
      reason: "facebook_login_binding_changed",
    } as const;
  if (
    !v.userExpiresAt ||
    Date.parse(v.userExpiresAt) <= expected.now.getTime() ||
    Date.parse(v.observedAt) > expected.now.getTime()
  )
    return {
      state: "unavailable",
      reason: "facebook_user_expired_or_unverified",
    } as const;
  if (
    ![
      "instagram_basic",
      "instagram_content_publish",
      "pages_show_list",
      "pages_read_engagement",
    ].every((scope) => parsed.scopes.includes(scope)) ||
    !v.pageTasks.some((task) => task === "MANAGE" || task === "CREATE_CONTENT")
  )
    return {
      state: "unavailable",
      reason: "facebook_publication_permission_missing",
    } as const;
  if (
    !parsed.scopes.some(
      (scope) => scope === "ads_read" || scope === "ads_management",
    )
  )
    return {
      state: "unavailable",
      reason: "conditional_page_role_unverified",
    } as const;
  return {
    state: "retained_credential",
    credential: parsed,
    facebookLogin: v,
  } as const;
}

export function legacyCredentialProjection(
  payload: CredentialPayload,
): LegacyCredentialPayload {
  return Object.freeze({
    accessToken: payload.accessToken,
    refreshToken: payload.refreshToken,
    scopes: Object.freeze([...payload.scopes]),
    expiresAt: payload.expiresAt,
  });
}
export function captureLegacyCredentialPayload(
  value: unknown,
): LegacyCredentialPayload {
  const invalid = (): never => {
    throw new Error(
      "Publication credential variant requires its private producer or a closed legacy data snapshot.",
    );
  };
  if (!value || typeof value !== "object" || Array.isArray(value))
    return invalid();
  const fields = [
    "accessToken",
    "refreshToken",
    "scopes",
    "expiresAt",
  ] as const;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (
    keys.length !== fields.length ||
    keys.some(
      (key) =>
        typeof key !== "string" || !fields.some((field) => field === key),
    )
  )
    return invalid();
  for (const field of fields)
    if (!descriptors[field] || !("value" in descriptors[field]))
      return invalid();
  const scopes: unknown = descriptors.scopes.value;
  if (!Array.isArray(scopes)) return invalid();
  const items = Object.getOwnPropertyDescriptors(scopes as object);
  const length = items.length?.value;
  if (!Number.isSafeInteger(length) || length < 0 || length > 64)
    return invalid();
  const copiedScopes: unknown[] = [];
  for (let i = 0; i < length; i++) {
    const descriptor = items[String(i)];
    if (!descriptor || !("value" in descriptor)) return invalid();
    copiedScopes.push(descriptor.value);
  }
  const parsed = legacyCredentialPayloadSchema.safeParse({
    accessToken: descriptors.accessToken.value,
    refreshToken: descriptors.refreshToken.value,
    scopes: copiedScopes,
    expiresAt: descriptors.expiresAt.value,
  });
  if (!parsed.success) return invalid();
  return Object.freeze({
    ...parsed.data,
    scopes: Object.freeze([...parsed.data.scopes]),
  });
}
export function assertGenericCredentialPayload(
  payload: LegacyCredentialPayload,
): void {
  captureLegacyCredentialPayload(payload);
}
