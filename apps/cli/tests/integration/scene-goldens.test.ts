import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import * as jsqr from "jsqr"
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

const BLOCK = 8

/** Average color of each 8x8 block, which hides how a platform smooths fonts. */
function blockColors(image: PNG) {
  const columns = Math.floor(image.width / BLOCK)
  const rows = Math.floor(image.height / BLOCK)
  const blocks = new Float64Array(columns * rows * 3)
  for (let y = 0; y < rows * BLOCK; y += 1) {
    for (let x = 0; x < columns * BLOCK; x += 1) {
      const block = (Math.floor(y / BLOCK) * columns + Math.floor(x / BLOCK)) * 3
      for (let channel = 0; channel < 3; channel += 1) {
        blocks[block + channel]! += image.data[(y * image.width + x) * 4 + channel]! / BLOCK ** 2
      }
    }
  }
  return blocks
}

/**
 * Difference relative to how much is drawn on the background, so a small scene
 * counts as much as a full-screen one. Goldens come from macOS. The same scene
 * on Linux measured up to 0.16, and the most similar other scene 0.42.
 */
function pictureDifference(actual: PNG, golden: PNG) {
  const [a, b] = [blockColors(actual), blockColors(golden)]
  let difference = 0
  let drawn = 0
  for (let index = 0; index < b.length; index += 1) {
    const channel = index % 3
    difference += Math.abs(a[index]! - b[index]!)
    drawn += Math.max(Math.abs(a[index]! - a[channel]!), Math.abs(b[index]! - b[channel]!))
  }
  return { difference: difference / Math.max(drawn, 1), drawn }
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
      const { difference, drawn } = pictureDifference(
        PNG.sync.read(frames[index]!),
        PNG.sync.read(readFileSync(goldenPath)),
      )
      expect(drawn, "the scene drew nothing").toBeGreaterThan(100)
      expect(difference).toBeLessThan(0.25)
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
