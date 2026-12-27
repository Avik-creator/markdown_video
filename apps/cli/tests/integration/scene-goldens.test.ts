import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import * as jsqr from "jsqr"
import pixelmatch from "pixelmatch"
import { PNG } from "pngjs"
import { beforeAll, describe, expect, it } from "vitest"

import { renderExactFrames, renderFrames } from "../../src/render.js"
import { ALL_SCENE_NAMES } from "./scene-names.js"

const integration = describe.skipIf(process.env.MV_SKIP_INTEGRATION === "1")
const testDir = path.dirname(fileURLToPath(import.meta.url))
const fixturesDir = path.resolve(testDir, "../../fixtures")
const goldensDir = path.join(testDir, "goldens/scenes")
const updating = process.env.MV_UPDATE_GOLDENS === "1"

/** The first scenes also have a transition, captured while it runs. */
const TRANSITIONS = ["fade", "slide", "wipe", "zoom", "magic"]
const samples = [
  ...ALL_SCENE_NAMES.map((name, scene) => ({ name, time: scene + 0.9 })),
  ...TRANSITIONS.map((name, scene) => ({ name: `transition-${name}`, time: scene + 0.35 })),
]

/** Share of the pixels drawn in either picture that differ between them. */
function drawnPixelDifference(actual: PNG, golden: PNG) {
  const { width, height } = golden
  const mismatched = pixelmatch(actual.data, golden.data, null, width, height, {
    threshold: 0.18,
    includeAA: false,
  })
  let drawn = 0
  for (let offset = 0; offset < golden.data.length; offset += 4) {
    const differsFromCorner = (image: PNG) =>
      [0, 1, 2].some((channel) => Math.abs(image.data[offset + channel]! - image.data[channel]!) > 24)
    if (differsFromCorner(golden) || differsFromCorner(actual)) drawn += 1
  }
  return { ratio: mismatched / Math.max(drawn, 1), drawn }
}

integration("scene goldens", () => {
  let frames: Buffer[]

  beforeAll(async () => {
    const result = await renderExactFrames({
      markdown: readFileSync(path.join(fixturesDir, "all-scenes.md"), "utf8"),
      times: samples.map((sample) => sample.time),
      resolution: "480p",
      cwd: fixturesDir,
      allowLocalImages: true,
    })
    expect(result.imageFailures).toEqual([])
    frames = result.frames.map((frame) => frame.png)
    if (updating) {
      mkdirSync(goldensDir, { recursive: true })
      samples.forEach(({ name }, index) => {
        writeFileSync(path.join(goldensDir, `${name}.png`), frames[index]!)
      })
    }
  }, 60_000)

  it.each(samples.map((sample, index) => ({ ...sample, index })))(
    "$name matches its golden",
    ({ name, index }) => {
      const goldenPath = path.join(goldensDir, `${name}.png`)
      expect(existsSync(goldenPath), `missing golden ${name}.png`).toBe(true)
      const { ratio, drawn } = drawnPixelDifference(
        PNG.sync.read(frames[index]!),
        PNG.sync.read(readFileSync(goldenPath)),
      )
      expect(drawn, "the scene drew nothing").toBeGreaterThan(100)
      expect(ratio).toBeLessThan(0.1)
    },
  )
})

integration("QR codes", () => {
  it("can be scanned from a rendered frame with the default colors", async () => {
    const url = "https://github.com/Avik-creator/markdown_video?from=qr"
    const { frames } = await renderFrames({
      markdown: `!scene\n!duration 2\n!background #101820\n!qr url:${url}\n`,
      times: [1.5],
      resolution: "1080p",
    })
    const image = PNG.sync.read(frames[0]!.png)
    const decoded = jsqr.default.default(new Uint8ClampedArray(image.data), image.width, image.height)
    expect(decoded?.data).toBe(url)
  }, 60_000)
})
