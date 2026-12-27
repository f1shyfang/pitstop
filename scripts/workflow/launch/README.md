# A short product update

This offline prototype for [#20](https://github.com/f1shyfang/pitstop/issues/20) makes one silent 12-second preview. It introduces a feature, highlights an example and shows a revision. The cards are original illustrations. The Pitstop example shows an industry profile, a deliberately unsupported percentage in a draft, and a possible rewrite. The percentage is fictional.

## Make a preview

Use Node 24, a local Chromium executable, the existing pinned Playwright installation, FFmpeg with libx264 and ffprobe. The renderer uses installed fonts. Nimbus Sans, C059 and Liberation Mono match the reference render. Run from the repository root. Set `PLAYWRIGHT_ROOT` to the directory containing the local Playwright package manifest if it is outside `.slowlane/e2e-tools`. Set `CHROMIUM` to override `/usr/bin/chromium`.

```sh
dir=scripts/workflow/launch
out=$(mktemp -d)
node "$dir/render.mjs" "$dir/example.json" "$out/launch.mp4"
LAUNCH_MOVIE="$out/launch.mp4" node --test "$dir/render.test.mjs"
printf '%s\n' "$out/launch.mp4"
```

The renderer uses a fresh offline browser context and draws local text and geometry on a canvas. It sends PNG frames directly to a single-threaded FFmpeg encoder. Only a finished file is linked to the requested destination, which must be new and on a filesystem supporting hard links. The result is a 1920 × 1080 H.264 MP4 at 24 fps with no audio stream. No account, provider key, workspace, public upload or app configuration is involved.

## Supply your own product copy

Copy [example.json](example.json) to a private local path and substitute that path for the example in the render command. Use only material cleared for the intended audience. Each of the three slides lasts four seconds. Use short lines that viewers can read with sound off. Review spelling, accuracy, pacing and legibility on a phone before sharing.

| Field              | Input                                                                     |
| ------------------ | ------------------------------------------------------------------------- |
| `product`          | One name, up to 22 characters                                             |
| `slides[].title`   | Two lines, up to 16 characters each                                       |
| `slides[].body`    | Two lines, up to 36 characters each                                       |
| `slides[].tab`     | One card label, up to 18 characters                                       |
| `slides[].content` | Two lines on the card, up to 24 characters each                           |
| `slides[].note`    | Two lines of commentary, up to 28 characters each                         |
| `highlight`        | Up to 16 characters matching part of the second content line on slide two |

Limits use JavaScript string length. Use plain text without extra whitespace, control codes or additional fields. The fixed layout works best with short left-to-right copy. Running the tests without `LAUNCH_MOVIE` checks the input contract only. Supplying the file adds a decoding check covering all frames, stream properties and changes between scenes.

## Demand remains untested

Before expanding the format, invite a technical team with a real update to prepare a preview from approved copy. Record whether they finish it, what they rewrite, whether they would share it and whether they request a second update. Keep reviewer responses private. A successful render only demonstrates feasibility. Any external outreach, sharing or demand decision remains separate under [#15](https://github.com/f1shyfang/pitstop/issues/15).
