import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

import { renderVideo } from "../../src/render.js"

const fixturesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../fixtures")

// Slow, so only the publish workflow runs these: MV_RELEASE_TESTS=1.
describe.skipIf(process.env.MV_RELEASE_TESTS !== "1")("release renders", () => {
  it.each([
    ["1440p", 2560, 1440],
    ["4k", 3840, 2160],
  ])("renders every scene type at %s", async (resolution, width, height) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "mv-release-"))
    try {
      const result = await renderVideo({
        markdown: await readFile(path.join(fixturesDir, "all-scenes.md"), "utf8"),
        markdownBaseDir: fixturesDir,
        allowLocalImages: true,
        outputPath: "all-scenes.mp4",
        cwd,
        resolution,
        fps: 10,
        speed: "fastest",
      })
      expect(result).toMatchObject({ width, height, imageFailures: [] })

      const [stream] = (JSON.parse(
        execFileSync("ffprobe", [
          "-v", "error", "-count_frames", "-select_streams", "v:0",
          "-show_entries", "stream=codec_name,width,height,nb_read_frames", "-of", "json",
          result.outputPath,
        ], { encoding: "utf8" }),
      ) as { streams: unknown[] }).streams
      expect(stream).toMatchObject({
        codec_name: "h264", width, height, nb_read_frames: String(result.totalFrames),
      })
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }, 600_000)
})
