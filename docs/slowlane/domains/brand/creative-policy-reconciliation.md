# Brand creative media policy ledger

This ledger records the accepted Brand media rules implemented by the Creative upload and ready-association paths. `BRAND_MEDIA_POLICY_VERSION` in `apps/web/src/modules/creative/infrastructure/brand-media.ts` is the stable version marker; bump it when a Brand MIME, measured-size, duration, or dimension rule changes. This describes implemented validation and collection bounds, not a Billing plan or entitlement.

## Accepted media

All byte limits use MiB (`1 MiB = 1,048,576 bytes`). MIME comes from the measured media inspection, and the ready-association port checks the exact MIME and measured values again before creating a Brand association.

| Brand use                          | Accepted MIME/container                                                                              | Measured limit                                                                                                                                  |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Logo, product image, general photo | `image/jpeg` (JPEG), `image/png` (PNG), `image/webp` (WebP)                                          | 10 MiB; maximum 4096 × 4096 and 40,000,000 pixels                                                                                               |
| General footage                    | `video/mp4` (ISO BMFF MP4), `video/quicktime` (MOV)                                                  | 50 MiB; 180 seconds; maximum 4096 × 4096 and 40,000,000 pixels                                                                                  |
| Past ad                            | Same image MIME types as photos, or the same video MIME types as general footage                     | Images: 10 MiB and photo dimensions. Videos: 50 MiB, 180 seconds, and video dimensions. The selected MIME family determines which rule applies. |
| Product demo                       | `video/mp4` (ISO BMFF MP4), `video/quicktime` (MOV)                                                  | 100 MiB; 30 seconds; maximum 4096 × 4096 and 40,000,000 pixels                                                                                  |
| Pronunciation audio                | `audio/mpeg` (MP3), `audio/mp4` (M4A/MP4), `audio/wav` (WAV), `audio/ogg` (Ogg), `audio/webm` (WebM) | 10 MiB; 60 seconds; one audio stream and no video stream                                                                                        |

The decoder checks media signatures and container names rather than trusting the upload hint. Accepted video codecs are H.264, HEVC, MPEG-4 Part 2, and MJPEG in MP4/MOV. Audio codecs are MP3 in MP3; AAC in M4A/MP4; PCM signed 16-bit, PCM signed 24-bit, or PCM float 32-bit in WAV; Opus or Vorbis in Ogg/WebM. Audio formats must contain exactly one audio stream and no video stream. Video must contain exactly one video stream, may also contain audio streams, and cannot contain other stream types. Image inspection requires the detected JPEG, PNG, or WebP format to match the requested MIME and then decodes the image.

The shared upload engine retains a 10-minute video ceiling for non-Brand contexts such as composer/custom. The Brand `library` context is capped at 180 seconds, and the dedicated demo context at 30 seconds. Upload declarations, completion checks, recovery/finalization, ready references, and Brand association constraints must keep these boundaries aligned.

## Collection bounds

The current code allows one logo association and one pronunciation association per workspace collection. Other Brand media uses, including product images, general photos, footage, past ads, and demos, have a 50-item collection bound. These values are API-side collection limits; they do not imply subscription pricing or a paid-plan entitlement.

## Private previews

The authenticated preview route rechecks workspace membership and the requested ready asset version on every request, then redirects with `Cache-Control: no-store` to a private signed read URL with a 120-second TTL. The gateway rejects a revoked or stale version on a later request. A signed bearer URL already issued may remain usable at the storage provider until its TTL expires; the system does not promise immediate revocation of that URL.

## Verification status

Unit tests cover exact-size and duration boundaries, supported MIME families, mixed image/video past-ad policies, and the separate Brand library versus non-Brand duration rules. The decoder implementation invokes ffprobe/ffmpeg with file-only protocols, explicit container and codec allowlists, process/time/resource limits, and a bubblewrap network/process sandbox. The current environment has the decoder binaries, but bubblewrap cannot create the required namespace (`Creating new namespace failed: Operation not permitted`). Therefore no actual decoder-acceptance result is claimed here; controlled-probe unit tests do not substitute for real decoder fixtures. No storage-provider acceptance was performed when no configured provider is available.
