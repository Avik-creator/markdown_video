import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { renderVideo } from "../../src/render.js"

const integration = describe.skipIf(process.env.MV_SKIP_INTEGRATION === "1")
const RATE = 8_000

/** Speaks a 1000 Hz tone for 2 seconds, whatever the text is. */
const TONE = { command: 'ffmpeg -v error -y -f lavfi -i "sine=frequency=1000:duration=2" "$MV_VOICE_OUTPUT"' }

const SCENES = `!scene
!duration 1
!text
Quiet

---

!scene
!duration 1
!voice "Longer than its scene."
!text
Spoken

---

!scene
!duration 1
!text
Quiet again
`

let root: string
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "mv-narration-"))
  // Quiet enough for a voice to stand out, as background music would be.
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=200:duration=9", "-af", "volume=2", path.join(root, "music.wav")])
})
afterAll(() => rm(root, { recursive: true, force: true }))

/** Loudness of one frequency band between two times. */
function level(file: string, frequency: number, from: number, to: number) {
  const pcm = execFileSync("ffmpeg", [
    "-v", "error", "-i", file, "-af", `bandpass=f=${frequency}:width_type=h:w=100`,
    "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-",
  ])
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2).slice(from * RATE, to * RATE)
  return Math.sqrt(samples.reduce((sum, value) => sum + value ** 2, 0) / samples.length)
}

function render(markdown: string, name: string, narration?: { command: string }) {
  return renderVideo({
    markdown, narration,
    outputPath: `${name}.mp4`, cwd: root, voiceCacheDir: path.join(root, "voice"),
    resolution: "480p", speed: "fastest", fps: 10,
  })
}

integration("narration", () => {
  it("lengthens the scene, speaks at the right time and captions it", async () => {
    const result = await render(SCENES, "voice", TONE)
    // 1 + (2 spoken + 0.3 tail) + 1 seconds.
    expect(result).toMatchObject({ totalFrames: 43, hasAudio: true, silentNarrationCount: 0 })
    expect(result.totalDuration).toBeCloseTo(4.3)

    const spoken = level(result.outputPath, 1000, 1.2, 2.8)
    expect(spoken).toBeGreaterThan(500)
    expect(level(result.outputPath, 1000, 0.1, 0.8)).toBeLessThan(spoken / 50)
    expect(level(result.outputPath, 1000, 3.4, 4.2)).toBeLessThan(spoken / 50)
    expect(await readFile(result.captionPaths!.srtPath, "utf8")).toContain(
      "00:00:01,000 --> 00:00:03,000\nLonger than its scene.",
    )
  }, 60_000)

  it("lowers the music while someone speaks", async () => {
    const result = await render(`!music ./music.wav volume:0.5 fade:0\n\n${SCENES}`, "ducked", TONE)
    const before = level(result.outputPath, 200, 0.2, 0.9)
    const during = level(result.outputPath, 200, 1.5, 2.8)
    const after = level(result.outputPath, 200, 3.9, 4.2)
    expect(before).toBeGreaterThan(300)
    expect(during).toBeLessThan(before / 2)
    expect(after).toBeGreaterThan(before * 0.7)
    expect(level(result.outputPath, 1000, 1.2, 2.8)).toBeGreaterThan(500)
  }, 60_000)

  it("renders silently at the declared length when nothing speaks", async () => {
    const result = await render(SCENES, "silent")
    expect(result).toMatchObject({ totalFrames: 30, hasAudio: false, silentNarrationCount: 1 })
  }, 60_000)
})
