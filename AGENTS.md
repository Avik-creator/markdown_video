<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

In this workspace, the Next.js package and its bundled docs are installed under `apps/web/node_modules/next/` rather than directly under the repository-root `node_modules/`.

# Markdown Video: agent guide

Markdown Video turns a Markdown script into an MP4 or GIF. The same script renders in the browser editor, the `markdown-video` CLI, the GitHub Action, and the MCP server, so a change to how a script parses or renders affects all four.

## Repository map

pnpm workspace + Turborepo, ESM throughout. Background on the layout is in `MONOREPO-NOTES.md`.

| Path | What it is |
| --- | --- |
| `packages/core` | Parser, directive schema, validation, docs, share-link codec, render geometry. Framework-free TypeScript. |
| `packages/scenes` | React scene renderers (`src/scenes/*Scene.tsx`), overlays, deterministic animation math, `SceneFrame`. |
| `apps/web` | Next.js editor, landing page, API routes, and the MCP server (`app/api/mcp/[transport]/route.ts`, `lib/mcp/`). |
| `apps/render` | Vite render page that the CLI and render worker load in Chromium. |
| `apps/cli` | The `markdown-video` npm CLI and programmatic renderer (Playwright Chromium + ffmpeg). |
| `apps/render-worker` | Authenticated Node/Chromium/ffmpeg rendering service used by MCP. |
| `action/` | Composite GitHub Action that runs the CLI. |
| `examples/` | Real `.video.md` scripts. Use them as syntax references. |

## Rules that are easy to break

- `packages/core/src/directive-schema.ts` is the single source of truth for directives. The parser tables, MCP docs, validation, editor completions and syntax guide all derive from it. Never hardcode a directive or option list anywhere else.
- Keep syntax keys (for example `bg`) separate from internal scene fields (for example `bgColor`).
- Import core only through `@markdown-video/core`. No relative paths into the package.
- Internal relative imports in `core` use explicit `.js` extensions (NodeNext ESM).
- Core stays framework-free. Zustand store types, DOM capture and ffmpeg.wasm code live in `apps/web`.
- Rendering must be deterministic: the same script must produce the same frames. Derive animation from the frame/time value, never from `Date.now()`, `Math.random()`, or timers.
- After changing `packages/core` or `packages/scenes` during `pnpm dev`, rebuild the package or restart dev. Consumers read the compiled `dist/`.
- Don't commit generated output: `dist/`, `apps/web/public/ffmpeg/`, `apps/web/lib/render-sandbox/cli-bundle/`, `.env*`.

## Common tasks

### Add or change a directive

1. Define it in `packages/core/src/directive-schema.ts`.
2. Parse it in `packages/core/src/parser/` (scene-specific parsers live in `parser/parsers/`).
3. Render it in `packages/scenes/src/scenes/` and wire the scene type into `SceneRenderer.tsx`.
4. Add parser tests in `packages/core/src/parser/__tests__` and a scene test in `packages/scenes/src/scenes/__tests__`.
5. Add or update a script in `examples/` that uses it.
6. Check it end to end with the CLI (below). The MCP docs and editor completions update from the schema on their own.

### Change MCP tools

Tools are registered in `apps/web/app/api/mcp/[transport]/route.ts`, and render tools live in `apps/web/lib/mcp/render-tools.ts`. Keep input caps (max lengths, 30s duration, resolution limits) in the schemas, and update the tests in the matching `__tests__` folders.

### Render a script locally

```sh
pnpm build
node apps/cli/dist/cli.js render examples/launch.video.md -o /tmp/launch.mp4 --overwrite --allow-outside-cwd
node apps/cli/dist/cli.js preview examples/launch.video.md --times 0,2,4 --json
node apps/cli/dist/cli.js doctor   # checks ffmpeg and Chromium
```

If output changes on purpose, regenerate the CLI goldens with `pnpm --filter markdown-video goldens:update` and say so in the PR.

## Script syntax at a glance

````md
!scene
!duration 2.4
!background #130a24
!transition fade
!text
this video is a text file.
size: 2xl
animation: fadeIn

---

!scene
!terminal
typing: true
```
$ markdown-video render launch.md -o launch.mp4
```
````

Scenes are separated by `---`. For the full directive list, read `directive-schema.ts`, or call the MCP tools `list_directives` and `get_directive_docs`.

## Verification

Run the CI sequence from the repository root after code changes. The root scripts delegate to workspace packages through Turborepo:

```sh
pnpm install --frozen-lockfile
pnpm audit --prod --audit-level=critical
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

The same `lint`, `typecheck`, `test`, `build`, and `dev` scripts also work standalone inside `apps/web`. `pnpm lint` may report non-blocking warnings, but must have zero errors. The full test suite is Vitest and currently includes jsdom/React integration tests as well as pure parser/store/export tests.

Rendering changes also need the integration suites, which require native `ffmpeg`/`ffprobe` and Chromium (`markdown-video install-browser`):

```sh
pnpm --filter markdown-video test:integration
pnpm --filter @markdown-video/render-worker test:integration
```

The KV Postgres integration tests run only when `KV_TEST_POSTGRES_URL` is set, and skip otherwise.
