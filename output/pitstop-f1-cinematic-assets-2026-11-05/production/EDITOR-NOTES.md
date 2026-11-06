CINEMATIC REVISION: CINEMATIC-DIRECTION.md defines lighting, optics and texture for this pack. Preserve the look of the supplied starting frames in all motion generation.

# Assembly notes

Master: 1920×1080, 25 fps, 65 seconds. All listed boundaries fall on exact 25 fps frames (1,625 total). Use a separate recomposition for vertical delivery; no vertical assets are included. Generated source images may have a slightly different landscape ratio: fit and crop to 16:9 in the edit, preserving hands, car and head exclusion.

1. Approve the three base references, then secondary references, then keyframes before spending on video generations. The supplied keyframes establish composition, not actual motion.
2. Generate G01–G13 separately with each starting frame. Choose an available clip duration long enough for a complete action, then trim. Keep useful handles. Do not ask the model to render typography, sound, reverse footage, or exact edit timing.
3. All side passes run left to right. The overhead car begins at the southern tangent pointing right and drives counterclockwise. The three white bars sit at that tangent. Reject a flipped or mirrored pass.
4. Add FAST LANE as tracked editor text on the sidepod only. Use white Inter Bold, 90% opacity, retain body seam/perspective and a little matching grain. The unbranded car references leave this area clear intentionally.
5. Implied impact only: use G09 full orange coverage + sound, then torso jolt. There is no generated person/vehicle collision.
6. RESET_TARGET.png, if included, is a pose reference. Actual RESET_FRAME.png MUST be exported from approved G06 after the car clears and the foot tap settles. Replace the planned G07/G10 starting frames if actual footage differs. Never label a generated still as a video final frame.
7. After G02/G03/G10, export the actual accepted hand pose and adjust downstream keyframes if needed. Supplied KF03/KF04 and KF10/KF11 are proposed pose matches, not footage-derived matches.
8. Rewind the actual G07–G11 clips, including their coverage, into four seconds, ending with a short hold on actual RESET_FRAME. Do not regenerate reverse movement. Preserve G06 as the third complete pass.
9. Overhead fallback: use ROAD_TOP plus transparent CAR_TOP as editor layers. Circle path must stay centered inside the asphalt ring. At bottom, heading right; moving toward right edge, heading up. Apply rotation tangent to path. Track road geography to the reference; use an exact circular editor path when a generated lap drifts.
10. Reveal: 26–27s orange circular stroke opens into a line on REVEAL_DARK; 27–28.5s use line wipe on LOGO; 28.5–30s expand line into the real UI_START screenshot. Use supplied exact graphics, not generated logo lettering.
11. Demo capture is not supplied. Obtain a real recording with no private data, no faces in source clips or playback, and a genuine supported workflow. Never pass the earlier campaign mockup off as a functioning interface. Disclose removed generation waits with a visible cut or “Time shortened” caption. If no genuine result exists, allocate 56–60s to supported workflow footage.
12. CTA is “Make your next move.” Confirmed destination: https://pitstop.michaelfeng.me. END_CARD includes the readable domain and “Get started” CTA.
13. Audio: one shoe impact; same engine pass signature for G02/G04/G06; one foot tap; rising engine under G07/G08; impact at full G09 coverage; airy stretched engine under G11; reverse whoosh and small reset click; duck engine beneath question; near-silence for cuff adjustment; clean tonal sting for reveal. SFX and music are not included.
14. Sound mix target for online preview: approximately -14 LUFS integrated, true peak at or below -1 dBTP. Check dialogue intelligibility on phone speakers. Export H.264 high-quality review master; retain an editable project separately.

## Wipe coverage fallback
KF09 establishes the correct right-facing entrance and road. If the generated pass leaves sky visible, keyframe scale/position on the car layer and insert WIPE_COVER.png for 1–2 frames at the impact cut. Color-match this editable orange plate to the actual car clip, add horizontal blur, and place BANG at full coverage. The supplied plate is an editor graphic, not a photoreal source frame.

## Race-car continuity
The driver wears a charcoal full-face helmet and an opaque visor in every angle; never show a face. Retain the same open-wheel chassis, wing stack, sidepod cuts, wheelbase and livery. The three passes remain left to right. G08 uses a front-wing camera push rather than headlights. A low F1 car cannot naturally wipe a normal-height camera edge to edge: use the very low sidepod angle and the supplied WIPE_COVER cut plate to guarantee full orange coverage before the implied impact cut.
