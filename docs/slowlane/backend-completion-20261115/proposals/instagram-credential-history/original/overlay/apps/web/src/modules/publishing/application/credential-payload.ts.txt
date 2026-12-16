export type InstagramFacebookLoginCredential = Readonly<{
  protocol: "instagram_facebook_login_v1";
  appId: string;
  graphVersion: string;
  userAccessToken: string;
  facebookUserId: string;
  userExpiresAt: string | null;
  pageId: string;
  pageTasks: readonly string[];
  professionalAccountId: string;
  observedAt: string;
}>;

export type LegacyCredentialPayload = Readonly<{
  accessToken: string;
  refreshToken: string | null;
  scopes: readonly string[];
  expiresAt: string | null;
}>;
export type CredentialPayload = LegacyCredentialPayload &
  Readonly<{
    instagramFacebookLogin?: InstagramFacebookLoginCredential;
  }>;
