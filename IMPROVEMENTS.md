# Markdown Video: Improvement Plan

Last updated 2026-12-27, after merging #48, #49 and #50. Everything that could be done in code is done.
What is left needs the owner.

## Needs the owner

- [ ] **Sign in once on the live site.** Accounts are on since #49, but the first real GitHub login has to be done by a person.
- [ ] **Hear `!voice` through OpenAI once.** Skipped for now. It was tested against a stand-in API and with real speech from macOS `say`.

## Done

- [x] npm release 0.2.0 is published, through the trusted publisher.

### Rendering correctness

- [x] Wait for images before capturing, and warn about those that fail.
- [x] Report script errors with line numbers; `--strict`, `validate`, and a `strict` input on the action.
- [x] Load local images in `render`, `preview` and `diff`, only from the script's folder or the working directory.
- [x] Tell MCP agents which images are missing from a render.
- [x] `!qr` drew a decoration that no scanner could read. It now draws a real code.
- [x] `!chart type:line` drew nothing, and neither did a pie with one slice.

The earlier plan said `!mockup src:` never renders. That was wrong; a test now covers it.

### Rendering speed

- [x] Reuse unchanged frames, capture through the DevTools protocol, and use up to four pages.
- [x] Check on macOS and Linux that every frame of every scene type equals a plain screenshot, byte for byte.
- [x] Publish benchmarks (`apps/cli/README.md`).
- [x] Render 1440p and 4K before each release, in the publish workflow.

### Product features

- [x] Voiceover with `!voice`, in the CLI: OpenAI or any command, cached audio, quieter music, captions.
- [x] Embed player at `/embed/<id>` and `/embed?md=`: 234 KB of JavaScript instead of 542 KB.
- [x] GitHub sign-in: save up to 50 projects from the editor's top bar, and open, update or delete them. Their links do not expire.
- [x] Shared projects are kept for 90 days after they were last opened, instead of 7 days after creation.

### Tests, CI and upkeep

- [x] Reference images for every scene type and transition.
- [x] Install ffmpeg in CI from cached packages; a warm install needs no network.
- [x] Dependency advisories: `pnpm audit --prod` reports none.
- [x] README structure and image path; deleted `run-chrome5s2.out`.
