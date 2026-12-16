# Studio generation modes

The Studio catalog, generation endpoint and Builder now agree on one mode per entry. The two AI tabs select different models and save distinct draft titles. Wall of Text stays a static image draft. A matching output type alone cannot enable generation for Custom or a composition format.

## What changed

The previous runtime emitted 48 rows for 46 slugs. A missing or empty discovery result left the fallback incomplete. A mismatched video row could label Wall of Text as available. The replacement derives each format and mode pair from the catalog and matches both keys. An authorized empty result returns 46 disabled entries. Failed discovery and workspace reads still fail. Supplied partial results stay partial.

The first repair still showed Images guidance for Videos and saved a video draft under the Images title. The Builder now takes its title, guidance and operation from the selected tab, including when the tab changes without remounting. Unknown tabs stay unavailable.

## Evidence

Source `8e3b11d04792e23c63716b34e35a4aa5228fbeff` compared with `dc4325a6d3f8dc8c3616cc8c9c38fe22c8ecf594` has ten changed files. [The evidence archive](evidence/w05-generation-mode-catalog) binds all ten by SHA-256 and stores 19 verified raw and compressed log hashes.

- Four catalog failures reproduced first. All 56 focused cases passed after the first change. The catalog matched all 46 distinct slugs in the recovery manifest, with no missing entry or alias.
- Independent review reproduced two Builder failures. One of three selected repository cases failed before the title repair, with 16 cases outside that selection. All 19 Builder cases then passed.
- Final route type generation, TypeScript and scoped Biome completed. All 157 cases across nine portable suites passed. A separate review passed 87 cases including nine independent controls. These totals overlap.

## Limits

The tests use controlled session, discovery, model and transport responses. The image producer still requires an authorized Brand image. The ordinary Builder does not supply that reference in this increment. An independent preparation check rejected the missing reference before billing. No provider, paid action, video reference support, new format renderer, storage change or live browser verification is implied. This covers catalog behavior for W05 and leaves end-to-end generation open.
