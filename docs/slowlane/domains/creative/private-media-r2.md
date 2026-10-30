# Configure private media on Cloudflare R2

Use a private R2 bucket for Brand and Creative files. Keep public bucket access disabled. This guide configures storage. Uploads also require the Billing quota bridge and a working isolated decoder described in [media integration](media-integration.md).

## Create the bucket

1. Enable R2 in the intended Cloudflare account. Review the subscription terms and usage charges in the dashboard before accepting them.
2. Create a dedicated private bucket for production media. Use a separate bucket for acceptance tests.
3. Create an R2 S3 API credential with Object Read and Write access restricted to that bucket. Store the credential directly in the deployment secret store.
4. Configure a lifecycle rule that aborts incomplete multipart uploads after one day.
5. Configure bucket CORS for the exact application origin. Production uses `https://slowlane.michaelfeng.me`.

```json
[
	{
		"AllowedOrigins": ["https://slowlane.michaelfeng.me"],
		"AllowedMethods": ["PUT", "GET", "HEAD"],
		"AllowedHeaders": ["Content-Type"],
		"ExposeHeaders": ["ETag"],
		"MaxAgeSeconds": 3600
	}
]
```

## Configure the application

Set these variables in the intended Vercel environment. Keep secrets out of source control and command output.

| Variable | Value |
| --- | --- |
| `CREATIVE_MEDIA_STORAGE_PROVIDER` | `r2` |
| `CREATIVE_MEDIA_R2_ACCOUNT_ID` | Cloudflare account ID |
| `CREATIVE_MEDIA_R2_BUCKET` | Private bucket name |
| `CREATIVE_MEDIA_R2_ACCESS_KEY_ID` | Bucket-scoped R2 S3 access key |
| `CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY` | Matching R2 S3 secret |
| `CREATIVE_MEDIA_SESSION_SECRET` | Random secret of at least 32 bytes for upload-session signatures |

R2 mode derives the account endpoint and uses region `auto`. It does not use AWS credentials. An incomplete R2 configuration leaves storage unavailable.

R2 uses immutable application keys instead of historical S3 object versions. The adapter retains conditional writes and server-side multipart verification. R2 cleanup uses an exact-key delete, a provider response receipt and an absence check. It does not call `ListObjectVersions`.

## Verify before accepting uploads

1. Verify that the production runtime has the real Billing quota adapter, its recovery integration and the isolated decoder. Storage credentials alone do not enable uploads.
2. Upload a synthetic image through Brand in a dedicated workspace. Confirm that the browser can read each part's ETag through CORS.
3. Confirm the ready media record, exact Brand association and private preview. Check that a different workspace cannot access the file.
4. Exercise multipart completion and recovery with a supported file larger than 8 MiB.
5. Verify deletion and retry in the disposable test bucket. Confirm the provider delete receipt, object absence and quota reconciliation.

Record actual results separately. Configuration and unit tests do not establish a successful production upload.

See Cloudflare's [S3 API compatibility](https://developers.cloudflare.com/r2/api/s3/api/), [R2 API credentials](https://developers.cloudflare.com/r2/api/tokens/) and [CORS configuration](https://developers.cloudflare.com/r2/buckets/cors/) documentation.
