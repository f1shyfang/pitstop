const base = "https://www.googleapis.com/auth/";
export const YOUTUBE_CONNECT_SCOPES = [
  `${base}youtube.upload`,
  `${base}youtube.readonly`,
  `${base}yt-analytics.readonly`,
] as const;
export const YOUTUBE_UPLOAD_SCOPE_ALTERNATIVES = [
  `${base}youtube.upload`,
  `${base}youtube`,
  `${base}youtube.force-ssl`,
  `${base}youtubepartner`,
] as const;
export const YOUTUBE_READ_SCOPE_ALTERNATIVES = [
  `${base}youtube.readonly`,
  `${base}youtube`,
  `${base}youtube.force-ssl`,
  `${base}youtubepartner`,
] as const;
export function hasYouTubeReadGrant(scopes: readonly string[]) {
  return YOUTUBE_READ_SCOPE_ALTERNATIVES.some((scope) =>
    scopes.includes(scope),
  );
}
export function hasYouTubePublicationGrant(scopes: readonly string[]) {
  return (
    hasYouTubeReadGrant(scopes) &&
    YOUTUBE_UPLOAD_SCOPE_ALTERNATIVES.some((scope) => scopes.includes(scope))
  );
}
