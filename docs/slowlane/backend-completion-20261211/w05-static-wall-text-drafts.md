# Static Wall of Text drafts

The existing prompt editor stays available. A user can deliberately start a separate static composition for the Wall of Text image format. The editor starts blank and keeps the exact supplied text, including line breaks and Unicode. It offers the seven existing text styles. A user can also leave the style unset or clear it.

## Saving and reopening

The server advertises version 1 of this authoring format independently of generation. It checks the actual parent and verifies that the request contains no media, script, prompt or unrelated options. Empty incomplete drafts are supported. The maximum is 10,000 UTF-16 code units. An unknown style, malformed text, a mismatched format or an extra field is rejected. Older prompt-only records retain their original representation.

The saved version is inspectable. Resuming it and saving produces a new immutable child. The original keeps its text, style and reviewed writing language. A changed workspace default requires review after a rejected save, even if a focus change intervenes. The member can deliberately choose an explicit supported language.

An acknowledgement needs to match the actual submitted composition and language proof. Pending child saves retain their original identity and use readback before another copy. An unconfirmed first save stays uncertain until a scoped read and an explicit review of duplicate risk. The recovery buffer belongs to the page and does not put the supplied text in browser storage. A full restart can lose local text.

## Verification

[Source and 58 log pairs](evidence/w05-static-wall-text-drafts) cover 19 files at `08e794c006b7f5ea5b6784780383eaa01adb9a91` against `e98aff3a30fa72249a057477eb91ed741bdab8c6`. Earlier failures include missing authoring and saved inspection, acceptance of malformed combinations, and the loss of a refused language default after a same-session refresh.

- The 45-entry PostgreSQL suite passed 23 cases at `dc5fad2e6e22dc08df698ed76e2805d0d46501d2`, including a 10,000-character composition, immutable child replay and unchanged execution and capacity records. The later changes were confined to the builders, shared writing-language hook and tests.
- Route type generation, TypeScript and 570 tests across 21 portable files passed. Scoped Biome completed with 19 warnings and five suggestions. The final independent review passed 66 existing and seven additional checks. These counts overlap. Identity, component and transport boundaries were controlled.

The static composition records author intent. It has no fonts, timing, rendered export or model instructions. A generic producer cannot silently consume a typed draft. Rendering, moving text over a clip, live generation and publishing remain separate work.
