import { describe, expect, it } from "vitest"

import { captureFrames, defaultCaptureConcurrency, type FrameSource } from "./capture.js"

/** A page whose picture depends only on `look(time)`. */
function fakeSource(
  look: (time: number) => string,
  delay: () => number = () => 0,
): FrameSource & { captures: number } {
  let shown: string | null = null
  return {
    captures: 0,
    async seek(time) {
      await new Promise((resolve) => setTimeout(resolve, delay()))
      const next = look(time)
      const changed = next !== shown
      shown = next
      return changed
    },
    async capture() {
      this.captures += 1
      return Buffer.from(shown ?? "")
    },
  }
}

async function capture(
  sources: FrameSource[],
  totalFrames: number,
  extra: Partial<Parameters<typeof captureFrames>[0]> = {},
) {
  const output: string[] = []
  const stats = await captureFrames({
    sources,
    totalFrames,
    frameTime: (frame) => frame,
    writeFrame: async (image, frame) => {
      expect(frame).toBe(output.length)
      output.push(image.toString())
    },
    segmentFrames: 4,
    ...extra,
  })
  return { output, stats }
}

describe("captureFrames", () => {
  it("writes frames in order when pages finish out of order", async () => {
    let call = 0
    const jitter = () => (call++ * 7) % 5
    const sources = [1, 2, 3].map(() => fakeSource((time) => `t${time}`, jitter))
    const { output } = await capture(sources, 50)
    expect(output).toEqual(Array.from({ length: 50 }, (_, frame) => `t${frame}`))
  })

  it("reuses images of unchanged frames without changing the output", async () => {
    const look = (time: number) => `look${Math.floor(time / 5)}`
    const sources = [fakeSource(look), fakeSource(look)]
    const { output, stats } = await capture(sources, 40)
    expect(output).toEqual(Array.from({ length: 40 }, (_, frame) => look(frame)))
    expect(stats.capturedFrames + stats.reusedFrames).toBe(40)
    expect(stats.reusedFrames).toBeGreaterThan(20)
  })

  it("does not run far ahead of a slow writer", async () => {
    let started = 0
    let writtenCount = 0
    let furthestAhead = 0
    const source = (): FrameSource => ({
      async seek() {
        started += 1
        furthestAhead = Math.max(furthestAhead, started - writtenCount)
        return true
      },
      capture: async () => Buffer.from("x"),
    })
    await captureFrames({
      sources: [source(), source()],
      totalFrames: 80,
      frameTime: (frame) => frame,
      segmentFrames: 4,
      writeFrame: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1))
        writtenCount += 1
      },
    })
    expect(furthestAhead).toBeLessThanOrEqual(4 * 2 * 2 + 4 * 2)
  })

  it("stops and reports the first error from a page", async () => {
    const broken = (): FrameSource => ({
      seek: async (time) => {
        if (time >= 6) throw new Error("page crashed")
        return true
      },
      capture: async () => Buffer.from("x"),
    })
    await expect(capture([broken(), broken()], 100)).rejects.toThrow("page crashed")
  })

  it("stops and reports an error from the writer", async () => {
    await expect(
      capture([fakeSource(String), fakeSource(String)], 100, {
        writeFrame: async (_image, frame) => {
          if (frame === 3) throw new Error("ffmpeg went away")
        },
      }),
    ).rejects.toThrow("ffmpeg went away")
  })

  it("stops when cancelled", async () => {
    const controller = new AbortController()
    await expect(
      capture([fakeSource(String)], 100, {
        signal: controller.signal,
        writeFrame: async (_image, frame) => {
          if (frame === 5) controller.abort()
        },
      }),
    ).rejects.toThrow("Render cancelled.")
  })

  it("stops when cancelled after every frame was captured", async () => {
    const controller = new AbortController()
    const written: number[] = []
    await expect(
      capture([fakeSource(String)], 4, {
        signal: controller.signal,
        writeFrame: async (_image, frame) => {
          await new Promise((resolve) => setTimeout(resolve, 60))
          written.push(frame)
          if (frame === 1) controller.abort()
        },
      }),
    ).rejects.toThrow("Render cancelled.")
    expect(written).toEqual([0, 1])
  })
})

describe("defaultCaptureConcurrency", () => {
  const base = { totalFrames: 900, pixelsPerFrame: 1920 * 1080, memoryBytes: 16 * 1024 ** 3 }

  it("scales with cores and stops at four pages", () => {
    expect(defaultCaptureConcurrency({ ...base, cpuCount: 1 })).toBe(1)
    expect(defaultCaptureConcurrency({ ...base, cpuCount: 4 })).toBe(2)
    expect(defaultCaptureConcurrency({ ...base, cpuCount: 32 })).toBe(4)
  })

  it("uses fewer pages when memory is short or the video is tiny", () => {
    expect(
      defaultCaptureConcurrency({ ...base, cpuCount: 8, memoryBytes: 2 * 1024 ** 3 }),
    ).toBe(1)
    expect(defaultCaptureConcurrency({ ...base, cpuCount: 8, totalFrames: 10 })).toBe(1)
  })
})
