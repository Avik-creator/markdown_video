import os from "node:os"

import type { CDPSession, Page } from "playwright-core"

import { RenderError, throwIfAborted } from "./errors.js"

export const MAX_CAPTURE_CONCURRENCY = 8

/**
 * Frames per unit of work. Consecutive frames stay on one page so unchanged
 * ones can be reused, while short units keep the pages evenly loaded.
 */
const SEGMENT_FRAMES = 15

/**
 * Pages to capture with. Two cores per page leaves room for ffmpeg and the
 * browser's own processes; the memory limit allows for 4K surfaces.
 */
export function defaultCaptureConcurrency({
  totalFrames,
  pixelsPerFrame,
  cpuCount = os.availableParallelism(),
  memoryBytes = os.totalmem(),
}: {
  totalFrames: number
  pixelsPerFrame: number
  cpuCount?: number
  memoryBytes?: number
}) {
  const bytesPerPage = 512 * 1024 ** 2 + pixelsPerFrame * 4 * 24
  return Math.max(
    1,
    Math.min(
      4,
      Math.floor(cpuCount / 2),
      Math.floor((memoryBytes * 0.5) / bytesPerPage),
      Math.ceil(totalFrames / SEGMENT_FRAMES),
    ),
  )
}

/** One browser page that can show and photograph any moment of the video. */
export interface FrameSource {
  /** Show time `t`. Resolves to false when the page looks exactly as before. */
  seek(time: number): Promise<boolean>
  /** Capture what the page currently shows. */
  capture(): Promise<Buffer>
}

export interface CaptureStats {
  capturedFrames: number
  reusedFrames: number
}

/**
 * Capture every frame using all sources and hand the frames to `writeFrame`
 * strictly in order. A frame that does not change its page reuses that page's
 * previous image. Sources never run far ahead of the writer, which bounds how
 * many finished frames are held in memory.
 */
export async function captureFrames({
  sources,
  totalFrames,
  frameTime,
  writeFrame,
  signal,
  segmentFrames = SEGMENT_FRAMES,
}: {
  sources: FrameSource[]
  totalFrames: number
  frameTime: (frame: number) => number
  writeFrame: (image: Buffer, frame: number) => Promise<void>
  signal?: AbortSignal | undefined
  segmentFrames?: number
}): Promise<CaptureStats> {
  const finished = new Map<number, Buffer>()
  const maxAhead = segmentFrames * sources.length * 2
  const stats: CaptureStats = { capturedFrames: 0, reusedFrames: 0 }
  let nextSegmentStart = 0
  let written = 0
  let writing: Promise<void> | null = null
  let failure: { error: unknown } | null = null
  let wake: Array<() => void> = []

  function notify() {
    const waiters = wake
    wake = []
    for (const resolve of waiters) resolve()
  }

  function fail(error: unknown) {
    failure ??= { error }
    notify()
  }

  async function writeReadyFrames() {
    for (;;) {
      const image = finished.get(written)
      if (!image || failure) return
      finished.delete(written)
      throwIfAborted(signal)
      await writeFrame(image, written)
      written += 1
      notify()
    }
  }

  function startWriting() {
    if (writing) return
    writing = writeReadyFrames()
      .catch(fail)
      .finally(() => {
        writing = null
        // A frame may have finished after the writer looked for it.
        if (finished.has(written) && !failure) startWriting()
        notify()
      })
  }

  async function runSource(source: FrameSource) {
    let image: Buffer | null = null
    while (nextSegmentStart < totalFrames && !failure) {
      const start = nextSegmentStart
      nextSegmentStart += segmentFrames
      while (start >= written + maxAhead && !failure) {
        await new Promise<void>((resolve) => wake.push(resolve))
      }

      const end = Math.min(start + segmentFrames, totalFrames)
      for (let frame = start; frame < end && !failure; frame += 1) {
        throwIfAborted(signal)
        const changed = await source.seek(frameTime(frame))
        if (changed || !image) {
          image = await source.capture()
          stats.capturedFrames += 1
        } else {
          stats.reusedFrames += 1
        }
        finished.set(frame, image)
        startWriting()
      }
    }
  }

  await Promise.all(sources.map((source) => runSource(source).catch(fail)))
  while (written < totalFrames && !failure) {
    await new Promise<void>((resolve) => wake.push(resolve))
  }
  // Never leave a write in progress behind for the caller's cleanup to race.
  while (writing) await writing
  if (failure) throw (failure as { error: unknown }).error
  return stats
}

/**
 * Capture through the DevTools protocol. Playwright's element screenshot takes
 * the same picture, but repeats layout, scrolling and stability checks that a
 * page showing one fixed frame does not need, at about twice the time.
 * `scale` must repeat the context's deviceScaleFactor, which belongs to
 * Playwright's own protocol session. Scaling the clip instead would round colors
 * and edges differently on Linux.
 */
export async function createPageCapture(
  page: Page,
  { selector, quality, scale }: { selector: string; quality: number; scale: number },
) {
  const box = await page.locator(selector).boundingBox()
  if (!box) throw new RenderError("The render page has nothing to capture.")
  const viewport = page.viewportSize()
  if (!viewport) throw new RenderError("The render page has no fixed size.")
  const session: CDPSession = await page.context().newCDPSession(page)
  await session.send("Emulation.setDeviceMetricsOverride", {
    ...viewport,
    deviceScaleFactor: scale,
    mobile: false,
  })

  return async () => {
    const { data } = await session.send("Page.captureScreenshot", {
      format: "jpeg",
      quality,
      clip: { x: box.x, y: box.y, width: box.width, height: box.height, scale: 1 },
    })
    const jpeg = Buffer.from(data, "base64")
    if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
      throw new RenderError("Chromium returned invalid JPEG data.")
    }
    return jpeg
  }
}
