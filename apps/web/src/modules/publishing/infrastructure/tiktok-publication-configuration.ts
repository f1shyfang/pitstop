import "server-only";
import { providerFetchConfiguration } from "@/modules/creative/infrastructure/provider-fetch-configuration";
/** Configuration names operator-reviewed prerequisite documents. Neither a hash
 * nor a test fixture is provider audit approval. There is no built-in policy,
 * default revision, unaudited public fallback, or implicit scheduling consent. */
export function tiktokDirectReviewConfiguration() {
  const auditRevision = process.env.PUBLISHING_TIKTOK_DIRECT_AUDIT_SHA256,
    schedulingRevision = process.env.PUBLISHING_TIKTOK_SCHEDULING_REVIEW_SHA256;
  if (
    !auditRevision ||
    !schedulingRevision ||
    !/^[a-f0-9]{64}$/u.test(auditRevision) ||
    !/^[a-f0-9]{64}$/u.test(schedulingRevision)
  )
    return null;
  const fetch = providerFetchConfiguration();
  if (!fetch) return null;
  return Object.freeze({
    auditRevision,
    schedulingRevision,
    urlPropertyRevision: fetch.urlPropertyRevision,
  });
}
