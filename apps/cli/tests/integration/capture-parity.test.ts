import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { parseMarkdownFull } from "@markdown-video/core"
import type { Browser, Page } from "playwright-core"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { openChromium } from "../../src/browser.js"
import { captureFrames, createPageCapture } from "../../src/capture.js"
import { prepareLocalImages, type LocalImages } from "../../src/local-images.js"
import { serveRenderPage, type RenderPageServer } from "../../src/static-server.js"

const integration = describe.skipIf(process.env.MV_SKIP_INTEGRATION === "1")
const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../fixtures")
const markdown = readFileSync(path.join(fixturesDir, "all-scenes.md"), "utf8")
const SELECTOR = '[data-scene-preview="true"]'
const FPS = 10

/**
 * Rendering captures over several pages, through the DevTools protocol, and
 * skips frames that did not change. None of that may alter a single frame, so
 * every frame is compared with a plain Playwright screenshot of that time.
 */
integration("fast capture", () => {
  let browser: Browser
  let server: RenderPageServer
  let images: LocalImages

  beforeAll(async () => {
    images = await prepareLocalImages({
      sources: ["./scene-image.svg"],
      baseDir: fixturesDir,
      cwd: fixturesDir,
    })
    browser = await openChromium()
    server = await serveRenderPage({ media: images.files })
  })
  afterAll(async () => {
    await browser?.close()
    await server?.close()
  })

  async function openPage(scale: number): Promise<Page> {
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: scale,
      reducedMotion: "reduce",
      colorScheme: "dark",
    })
    const page = await context.newPage()
    await page.goto(`${server.url}/?aspect=16:9`)
    await page.waitForFunction(() => window.__mv)
    await page.evaluate(
      ([source, imageUrls]) => window.__mv!.load(source, { imageUrls, narrationDurations: {} }),
      [markdown, images.urls] as const,
    )
    return page
  }

  it.each([2 / 3, 1.5])("matches a plain screenshot of every frame of every scene type at %fx", async (scale) => {
    const totalFrames = parseMarkdownFull(markdown).scenes.length * FPS
    const frameTime = (frame: number) => frame / FPS
    const quality = 95

    // Pages take interleaved frames, so no page sees two neighbours in a row.
    const expected: Buffer[] = []
    const plainPages = await Promise.all([openPage(scale), openPage(scale), openPage(scale)])
    await Promise.all(
      plainPages.map(async (page, offset) => {
        const target = page.locator(SELECTOR)
        for (let frame = offset; frame < totalFrames; frame += plainPages.length) {
          await page.evaluate((time) => window.__mv!.seek(time), frameTime(frame))
          expected[frame] = await target.screenshot({ type: "jpeg", quality, scale: "device" })
        }
      }),
    )
    await Promise.all(plainPages.map((page) => page.context().close()))

    const pages = await Promise.all([openPage(scale), openPage(scale), openPage(scale)])
    const actual: Buffer[] = []
    const stats = await captureFrames({
      sources: await Promise.all(
        pages.map(async (page) => ({
          seek: (time: number) => page.evaluate((t) => window.__mv!.seek(t), time),
          capture: await createPageCapture(page, { selector: SELECTOR, quality, scale }),
        })),
      ),
      totalFrames,
      frameTime,
      writeFrame: async (jpeg) => void actual.push(jpeg),
    })

    await Promise.all(pages.map((page) => page.context().close()))

    const different = expected.flatMap((jpeg, frame) =>
      jpeg.equals(actual[frame]!) ? [] : [`scene ${Math.floor(frame / FPS) + 1}, ${frame % FPS}`],
    )
    expect(different).toEqual([])
    expect(actual).toHaveLength(totalFrames)
    expect(stats.reusedFrames).toBeGreaterThan(0)
    console.info(`reused ${stats.reusedFrames} of ${totalFrames} frames`)
  }, 120_000)
})
