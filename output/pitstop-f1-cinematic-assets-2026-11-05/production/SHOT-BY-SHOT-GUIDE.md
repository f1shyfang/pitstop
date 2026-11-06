# Pitstop — cinematic F1 / 65-second production guide

Cinematic revision: every photographic scene now uses the blue-hour treatment defined in CINEMATIC-DIRECTION.md. Preserve that supplied starting-frame look throughout motion generation. VIDEO-PROMPTS.json contains the final style-preservation prefix; the scene actions below remain binding. Logos and real UI remain crisp and clean.

# 1. Build the shared image references

For this version, I’ve assigned a consistent visual direction:

- **Character:** charcoal bomber jacket, pale grey cuffs, black trousers, off-white sneakers. The head stays outside the frame.
- **Car:** burnt-orange Formula 1 single-seat open-wheel car, black slick tires, charcoal halo and wings, one charcoal stripe along the nose and engine cover.
- **Location:** dry asphalt, a low white curb, and three distinctive white road markings.
- **Lighting:** sculpted dusk backlight from upper left in the ground shots.
- **Format:** 16:9 master, with separately composed vertical starting frames where needed.

These are proposed creative choices. You can replace them before creating the reference assets, then keep the chosen look fixed.

| Reference asset | What the image should contain |
|---|---|
| **`CHAR_BODY.png`** | One character framed from below the collarbone to the shoes. Establish the exact jacket, cuffs, trousers, body proportions, and footwear. |
| **`CHAR_HAND.png`** | Close view of the same character’s hands and jacket cuffs. Preserve skin tone, sleeve seams, and cuff construction. |
| **`CHAR_SHOE.png`** | Close view of the same shoes and trouser hems. |
| **`CAR_SIDE.png`** | Clean side profile of the car, facing right. Leave a blank area on the sidepod for FAST LANE lettering to be added during editing. |
| **`CAR_FRONT.png`** | Front three-quarter view of that exact car, preserving its front wing, suspension, paint, and stripe. |
| **`CAR_TOP.png`** | Direct overhead view of that exact car, with its nose pointing right. |
| **`ROAD_SIDE.png`** | Empty ground-level road composition. Camera faces north across the southern section of the circular road. Include the three white road markings. |
| **`ROAD_TOP.png`** | Overhead view of the same circular road, north up. The matching road markings sit at the bottom of the circle. |
| **`MASTER_SIDE.png`** | Character placed into `ROAD_SIDE`, framed below the collarbone. Character in the right half, with space for the car to enter from the left. |
| **`LOGO.png`** | The supplied Pitstop logo with a transparent background. |
| **`UI_START.png` / `UI_END.png`** | Actual screenshots of the product at the beginning and end of the demonstrated workflow. |

Create the character and car once, then derive their other angles from those approved images.

**Keep the road geography consistent:** all three ground-level passes travel **left to right**. In the overhead shot, the car travels **counterclockwise**, which gives the same left-to-right movement along the bottom of the circle.

# 2. How to use the prompts

For each shot below:

1. Use its listed references to create the specified **starting image**, named `KF01.png`, `KF02.png`, and so on.
2. Upload that image as the video model’s starting frame.
3. Paste the **video prompt**.
4. Generate a supported clip duration with enough room for the action, then trim it to the final edit timing.

This separates appearance from movement: the starting image establishes the composition, subject, lighting, and style, while the prompt describes the action and camera movement. That is the image-to-video approach described in Runway’s guidance. [Runway Academy](https://academy.runwayml.com/guides/prompting-guide?utm_source=chatgpt.com)

If your selected model supports additional subject references, attach the relevant character or car image too. The supported inputs depend on the model and mode; the filenames here are labels for your assets, rather than universal attachment syntax. [docs.cloud.google.com](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/video/generate-videos-from-references?utm_source=chatgpt.com)

**All times below refer to the final edit.** Add voiceover, engine sounds, impacts, exact lettering, captions, and the logo during editing.

# 3. Scene-by-scene generation prompts

## G01 — Opening footstep

**Final timing:** 0.00–0.72 seconds  
**References:** `CHAR_SHOE.png` + `ROAD_SIDE.png`  
**Starting image:** `KF01.png`

**Frame and lighting:** Low side close-up, approximately 30 cm above the ground, with a 24–35 mm equivalent perspective. The right shoe hovers just above the asphalt, pointing screen right. Narrow warm rim light with cool ambient fill catches the shoe edge and trouser hem.

**Video prompt:**

```text
Locked low camera. The right shoe completes one natural step towards screen right, lands on the asphalt and takes the body weight. The trouser hem settles. Real-time physical movement, one continuous close-up, steady framing.
```

**Edit:** Keep one clean footfall. Add a distinct shoe-on-asphalt sound.

---

## G02 — First car pass

**Final timing:** 0.72–2.00 seconds  
**References:** `MASTER_SIDE.png` + `CHAR_BODY.png` + `CAR_SIDE.png`  
**Starting image:** `KF02.png`

**Frame and lighting:** Locked side composition with a 35 mm equivalent perspective. Character mid-step in the right half, cropped below the collarbone. The identifiable orange car begins at the left edge, facing right in the foreground lane. Preserve the master’s light and road markings.

**Video prompt:**

```text
Locked side camera. The orange car accelerates across the foreground once from left to right and exits. Behind it, the walker interrupts a step and makes one small startled hand jerk. The camera stays level and the body remains framed below the collarbone. The road and lighting remain fixed.
```

**Edit:** This is the first complete pass. Add one sharp engine rush.

---

## G03 — “What was that?”

**Final timing:** 2.00–3.20 seconds  
**References:** `CHAR_HAND.png` + `MASTER_SIDE.png` + the approved final pose from G02  
**Starting image:** `KF03.png`

**Frame and lighting:** Tight 70–85 mm equivalent close-up of the left hand beside the jacket. Match the sleeve position from the first pass. The road falls softly out of focus; the fingers and cuff remain clearly lit.

**Video prompt:**

```text
Locked close-up. The left hand turns palm-up in one small questioning gesture, the fingers open naturally, then the hand holds the pose. The jacket sleeve moves slightly with the wrist. The background stays steady.
```

**Edit:** Add voiceover: **“What was that?”**

Save the approved palm-up pose for the next shot.

---

## G04 — Second car pass

**Final timing:** 3.20–5.00 seconds  
**References:** `MASTER_SIDE.png` + `CAR_SIDE.png` + the approved G03 hand pose  
**Starting image:** `KF04.png`

**Frame and lighting:** Make this as an edit of `KF02.png`. Keep the same camera, road, light, and car entry position. The character’s feet are now stopped. Extend the left forearm slightly forward so the raised palm is visible clear of the torso.

**Video prompt:**

```text
Locked side camera. The same orange car crosses the foreground once from left to right and exits. The performer stays planted behind it, holding the left palm up and forward, clear of the torso. The sleeve moves slightly in the passing air. Framing and lighting stay steady.
```

**Edit:** Repeat the same engine signature. Add voiceover: **“Again?”**

---

## G05 — Fast Lane car detail

**Final timing:** 5.00–5.72 seconds  
**References:** `CAR_SIDE.png` + `ROAD_SIDE.png` for lighting  
**Starting image:** `KF05.png`

**Frame and lighting:** Tight 85 mm equivalent view of the orange sidepod panel, body seam, and blank decal area. Keep the cockpit and driver outside the composition. Use a broad, soft reflection across the paint.

**Video prompt:**

```text
A very slow, short camera slide along the stationary orange car’s side panel. The broad soft reflection moves smoothly across the paint. The car panel and body seams remain rigid and consistent.
```

**Edit:** Track **FAST LANE** onto the blank sidepod area. Keep the lettering exact and readable.

---

## G06 — Third car pass

**Final timing:** 5.72–8.00 seconds  
**References:** `MASTER_SIDE.png` + `CAR_SIDE.png` + `CHAR_SHOE.png`  
**Starting image:** `KF06.png`

**Frame and lighting:** Another pose variation of `KF02.png`. Same camera and car entry position. Character has the **right hand on the hip**, left arm relaxed, feet planted. Keep the shoes and road markings visible.

**Video prompt:**

```text
Locked side camera. The orange car makes one complete left-to-right pass and exits. The performer remains standing with the right hand on the hip, then taps the left foot once and settles. The left hand hangs beside the jacket. The composition remains steady.
```

**Edit:** Add a foot tap and restrained exhale.

**Save the clean final frame as `RESET_FRAME.png`.** This exact pose becomes the destination of the rewind.

---

## G07 — The hand tightens

**Final timing:** 8.00–8.36 seconds  
**References:** `CHAR_HAND.png` + `RESET_FRAME.png`  
**Starting image:** `KF07.png`

**Frame and lighting:** Tight 85 mm equivalent view of the relaxed left hand hanging beside the jacket. Preserve the pose and lighting established at the end of G06.

**Video prompt:**

```text
Locked close-up. The relaxed left fingers tighten once into a small fist. The cuff and sleeve remain consistent and the hand stays at the same position beside the jacket. Hold the closed hand briefly.
```

**Edit:** Use only the tightening movement. Start a rising engine cue from off-screen.

---

## G08 — Front-wing approach insert

**Final timing:** 8.36–8.72 seconds  
**References:** `CAR_FRONT.png` + `ROAD_SIDE.png`  
**Starting image:** `KF08.png`

**Frame and lighting:** Low, tight 70–100 mm equivalent view of one front-wing and the suspension. Orange paint and the nose stripe identify the same car. Keep the cockpit and driver outside the crop.

**Video prompt:**

```text
A short rapid camera push towards the stationary front-wing and suspension. The front-wing shape, suspension geometry and orange paint remain rigid. The push finishes close to the same front-wing.
```

**Edit:** The rapid push suggests the approaching impact. Keep this insert very brief.

---

## G09 — Car wipe and impact

**Final timing:** 8.72–9.12 seconds  
**References:** `CAR_SIDE.png` + `ROAD_SIDE.png`  
**Starting image:** `KF09.png`

**Frame and lighting:** The orange car body enters extremely close to the lens from the left. This image contains the car and background only. The body must be close enough to cover the entire frame.

**Video prompt:**

```text
Locked camera. The orange car body sweeps very close past the lens from left to right, briefly filling the entire frame with a motion-blurred orange surface, then clears to the same empty road. One continuous wipe.
```

**Edit:** Place **BANG** at the moment of full coverage, then cut to G10.

If the generated wipe does not cover the frame, build it from the approved car image with horizontal movement and motion blur in the editor.

---

## G10 — Torso recoil

**Final timing:** 9.12–10.00 seconds  
**References:** `CHAR_BODY.png` + `CHAR_HAND.png` + `RESET_FRAME.png` + G07’s final hand pose  
**Starting image:** `KF10.png`

**Frame and lighting:** Chest-to-waist crop with a 50–70 mm equivalent perspective. Begin with the same stance as the reset frame: right hand on hip, left hand tightened. Preserve the road light.

**Video prompt:**

```text
Locked chest-down shot. The torso makes one short backward jolt, the right hand releases from the hip, and the left forearm lifts slightly. The performer remains upright and settles. The jacket hem and cuffs respond naturally to the movement.
```

**Edit:** Add a short camera jolt. Preserve the left arm’s final angle for the slow-motion detail.

---

## G11 — Time stretches

**Final timing:** 10.00–13.00 seconds  
**References:** `CHAR_HAND.png` + the approved final frame from G10  
**Starting image:** `KF11.png`

**Frame and lighting:** 85 mm equivalent close-up of the left hand and cuff. Match the arm angle from G10. Fingers begin partly closed. Narrow warm rim light with cool ambient fill defines the fingertips and fabric edge.

**Video prompt:**

```text
Extreme slow motion in a locked close-up. The left fingers slowly uncurl while the sleeve lifts slightly and settles as though time is suspended. The hand anatomy and cuff shape stay stable. One small continuous movement, sharply readable fabric.
```

**Edit:** Stretch the engine into a low, airy sound. Add normal-speed voiceover: **“Hang on.”**

Any floating flecks can be added separately.

---

## E01 — Rewind

**Final timing:** 13.00–17.00 seconds  
**Sources:** Approved G07–G11 clips + `RESET_FRAME.png`

Build this in the editor by reversing the actual footage:

1. Slow-motion hand and sleeve.
2. Torso recoil.
3. Orange car wipe.
4. Front-wing push.
5. Tightening hand.
6. Settle onto `RESET_FRAME.png`.

Fit the reversed sequence into four seconds, ending with a brief readable hold. Add a reversed rush and a small click at the reset.

**Keep the third complete pass intact.** The rewind takes the character back to just before the implied impact.

---

## G12 — The car is going in circles

**Final timing:** 17.00–21.00 seconds, then reused through 24.00  
**References:** `ROAD_TOP.png` + `CAR_TOP.png`  
**Starting image:** `KF12.png`

**Frame and lighting:** Strict overhead view with north at the top. The entire circular road is visible. Position the car at the three white markings at the bottom, nose pointing right. Match northwest light and southeast shadows.

**Video prompt:**

```text
Locked overhead camera. The orange car drives one complete counterclockwise lap around the circular road and returns to the three white bars at the bottom, continuing forward. It follows the road smoothly with its nose aligned to its direction of travel. The car, road geometry and lighting remain consistent.
```

**Edit:** Generate a readable full circuit, then retime it to the four-second reveal. Continue or repeat the approved lap for the question.

If the generated path changes shape, animate `CAR_TOP.png` around `ROAD_TOP.png` in the editor, rotating the car to follow the road.

### E02 — The question

**Final timing:** 21.00–24.00 seconds

Continue the approved overhead footage. Add voiceover and two readable lines of text:

> **Are your AI UGC ads  
> going in circles?**

Keep the driving path visible and lower the engine under the voice.

---

## G13 — Calm cuff adjustment

**Final timing:** 24.00–26.00 seconds  
**References:** `CHAR_HAND.png` + `CHAR_BODY.png` + `ROAD_SIDE.png`  
**Starting image:** `KF13.png`

**Frame and lighting:** Composed 50–70 mm equivalent close-up of both hands at waist height. The right hand is ready to adjust the left cuff. Match the original jacket and low-key dusk road lighting.

**Video prompt:**

```text
Locked close-up. The right hand calmly straightens the left jacket cuff in one precise movement, then releases it. Both hands settle naturally. The fabric remains the same and the body feels composed and still.
```

**Edit:** Let the engine drop away. Add voiceover:

> **“Take a different lane.”**

This is the character’s visible shift from frustration to control.

# 4. Logo, demo, and closing scenes

## E03 — Pitstop cinematic reveal

**Final timing:** 26.00–30.00 seconds  
**Assets:** `LOGO.png` + `UI_START.png`

Build the precise animation in the editor:

| Time | Action |
|---|---|
| **26.00–27.00** | A circular light trail opens into a straight line on a dark field. |
| **27.00–28.50** | The line reveals the actual Pitstop wordmark. |
| **28.50–30.00** | The line becomes the edge of the real product screen, which expands into the demo. |

**Voiceover:** “Meet Pitstop.”

If you want a generated atmospheric background underneath the logo, use:

```text
Locked view of a nearly black field with faint atmospheric depth and a very subtle soft haze. Restrained contrast, a calm cinematic finish.
```

Composite the actual logo and line animation over it.

## E04 — Product demonstration

**Final timing:** 30.00–56.00 seconds  
**Assets:** `DEMO_CAPTURE.mp4`, `UI_START.png`, `UI_END.png`

Use a real screen recording of one complete workflow. Add deliberate crops and camera-like movement in the editor.

| Time | Show | Suggested voiceover |
|---|---|---|
| **30–36** | Product or brand information being entered. | “Start with your product and the details that matter.” |
| **36–42** | A working creative choice, such as hook, angle, or format. | “Choose the direction for your ad.” |
| **42–49** | The actual result opening. | “Then bring it to life.” |
| **49–56** | One actual revision and its result, where supported. | “Make it yours.” |

Keep faces out of the chosen interface views. Make any removed generation wait visible as an edit.

## E05 — Finished output

**Final timing:** 56.00–60.00 seconds  
**Asset:** `DEMO_RESULT.mp4`

Show a genuine faceless output using product footage, hands, text, or motion graphics, where the product supports it. Let its own audio play.

If a suitable faceless result is unavailable, give this time to the supported workflow.

## E06 — End card

**Final timing:** 60.00–65.00 seconds  
**Assets:** `LOGO.png` + `END_CARD.png`; CTA: “Make your next move.” Destination: https://pitstop.michaelfeng.me. CTA: Get started.

Hold the logo, one CTA, and the destination still and readable.

**Suggested voiceover:**

> **“Make your next move. Meet Pitstop.”**

# 5. The continuity rules to keep beside the generator

- **One approved character:** same jacket, cuffs, trousers, shoes, and hands throughout.
- **One approved car:** same body, wheels, paint, front-wings, and nose/engine-cover stripe in every angle.
- **One approved road:** same curb, asphalt, road markings, light, and shadows.
- **One action per generated shot:** a pass, a gesture, an insert, or a camera movement.
- **Three complete passes:** all left to right, followed by the separate impact inserts.
- **Faceless throughout:** the head stays outside the composition, including reflections and demo playback.
- **Correct frames before continuing:** fix a changed cuff, distorted hand, or altered car before using that frame as the next shot’s reference.
- **Reuse approved footage:** the rewind comes from the existing clips; the question uses the existing overhead lap.

The first assets to lock are **`CHAR_BODY.png`, `CAR_SIDE.png`, and `ROAD_TOP.png`**. Those establish the character, vehicle, and geography that the rest of the film depends on.