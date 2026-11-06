# Guido assistant avatar — 5 November 2026

Added a generated Guido-from-Cars portrait as a 17 KiB WebP asset and a shared Next Image component. The portrait appears in the chat launcher, new-chat welcome, assistant replies, planning messages and Dataset answer labels. The landing preview was recaptured from the production shell with synthetic identity and API responses.

Seven focused component tests passed. Changed source passed Biome with two existing image-element warnings in unrelated preview rendering. Desktop and mobile browser component checks verified that avatars load, the new-chat welcome includes both expected portrait instances and mobile content does not overflow. Screenshots: `/tmp/guido-avatar-chat-desktop.png` and `/tmp/guido-avatar-chat-mobile.png`. These checks use mocked identity/API boundaries and do not claim a live AI response.

Source image: `/Users/mf/.codex/generated_images/01a1aa8c-20c4-7272-8447-4d72438966f4/exec-777bee3e-671a-4b5f-9509-f9268fbed2d9.png`. The project asset is `apps/web/public/guido-avatar.webp`.

Production deployment `dpl_EQ8NQ4oQmX75c5XeetFWYQbb8exZ` is READY and aliased to https://pitstop.michaelfeng.me. Production build and TypeScript checks passed. The live avatar and landing preview checksums match the verified assets; the Next Image optimization endpoint returns a valid image for the avatar.
