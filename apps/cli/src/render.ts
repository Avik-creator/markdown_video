import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises"
import { existsSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"

import { type Browser, type Page } from "playwright-core"
import {
  applyNarrationDurations,
  captionSidecarPathsForOutput,
  collectImageSources,
  createRenderPlan,
  generateCaptionSidecars,
  getTimelineSegments,
  parseMarkdownFull,
  validateExportInput,
  type RenderPlan,
} from "@markdown-video/core"

import { openChromium } from "./browser.js"
import {
  captureFrames,
  createPageCapture,
  defaultCaptureConcurrency,
  MAX_CAPTURE_CONCURRENCY,
  type FrameSource,
} from "./capture.js"
import { RenderError, throwIfAborted, UsageError } from "./errors.js"
import { assertFfmpegReady } from "./ffmpeg-check.js"
import { buildFfmpegArgs, startFfmpeg, type FFmpegProcess } from "./ffmpeg.js"
import { prepareLocalImages, type LocalImages } from "./local-images.js"
import { prepareMusicInput } from "./music.js"
import { prepareNarration, type NarrationOptions } from "./narration.js"
import { resolveOutputPath } from "./paths.js"
import { imageFailureMessage, type ImageLoadFailure } from "./image-warnings.js"
import { serveRenderPage, type RenderPageServer } from "./static-server.js"
import {
  resolveRenderSettings,
  type RenderSettings,
} from "./settings.js"

export const MAX_MARKDOWN_BYTES = 512 * 1024
export const MAX_PREVIEW_FRAME_COUNT = 16
export const DEFAULT_PREVIEW_FRAME_COUNT = 5

export interface RenderProgress {
  phase: "preparing" | "capturing" | "encoding" | "complete"
  frame: number
  totalFrames: number
  percent: number
}

export interface RenderVideoOptions {
  markdown: string
  outputPath: string
  cwd?: string | undefined
  resolution?: string | undefined
  quality?: string | undefined
  speed?: string | undefined
  format?: string | undefined
  aspectRatio?: string | undefined
  locale?: string | null | undefined
  fps?: number | undefined
  overwrite?: boolean | undefined
  allowOutsideCwd?: boolean | undefined
  ffmpegPath?: string | undefined
  chromiumExecutablePath?: string | undefined
  /**
   * Preserve the CLI's document-rendering semantics by default: image scenes
   * may reference remote URLs. Service embedding the renderer should pass
   * false so Chromium can only reach the loopback static asset origin.
   */
  allowRemoteNetwork?: boolean | undefined
  /** Base directory for relative !music and image paths. Defaults to cwd. */
  markdownBaseDir?: string | undefined
  /**
   * Let relative image paths load files from the markdown's folder or cwd.
   * Off by default, so a service rendering untrusted markdown exposes no files.
   */
  allowLocalImages?: boolean | undefined
  /** Browser pages capturing at once, 1-8. Defaults to what the machine can take. */
  concurrency?: number | undefined
  /**
   * Composite generated captions into video frames as DOM during capture.
   * Burn-in needs no ffmpeg subtitles filter or libass build: captions are
   * rendered by the browser inside the captured scene, so encoding receives
   * frames that already contain them.
   */
  burnCaptions?: boolean | undefined
  /** Speak `!voice` text. Without this, narrated scenes stay silent. */
  narration?: NarrationOptions | undefined
  /** Where spoken clips are kept between renders. Defaults to the user cache. */
  voiceCacheDir?: string | undefined
  /** Stop at the first image that does not load, instead of leaving it out. */
  failOnImageError?: boolean | undefined
  signal?: AbortSignal | undefined
  onProgress?: ((progress: RenderProgress) => void) | undefined
}

export interface RenderVideoResult {
  outputPath: string
  format: string
  width: number
  height: number
  fps: number
  totalFrames: number
  totalDuration: number
  elapsedSeconds: number
  captionCount?: number | undefined
  captionPaths?: { srtPath: string; vttPath: string } | undefined
  hasAudio?: boolean | undefined
  captionsBurnedIn?: boolean | undefined
  /** Scenes with `!voice` text that nothing spoke. */
  silentNarrationCount?: number | undefined
  /** Images that did not load and are therefore missing from the frames. */
  imageFailures: ImageLoadFailure[]
}

export type RenderVideoBufferOptions = Omit<
  RenderVideoOptions,
  "outputPath" | "cwd" | "format" | "overwrite" | "allowOutsideCwd"
> & {
  /** Reject before reading the output into memory when it exceeds this size. */
  maxOutputBytes?: number | undefined
}

export interface RenderVideoBufferResult {
  mp4: Buffer
  format: "mp4"
  width: number
  height: number
  fps: number
  totalFrames: number
  totalDuration: number
  elapsedSeconds: number
  sizeBytes: number
  /** Images that did not load and are therefore missing from the frames. */
  imageFailures: ImageLoadFailure[]
}

export interface RenderFramesOptions {
  markdown: string
  /** Explicit timeline times. When omitted, five times span the full duration. */
  times?: number[] | undefined
  resolution?: string | undefined
  aspectRatio?: string | undefined
  locale?: string | null | undefined
  chromiumExecutablePath?: string | undefined
  /** See RenderVideoOptions.allowRemoteNetwork. */
  allowRemoteNetwork?: boolean | undefined
  cwd?: string | undefined
  /** Base directory for relative image paths. Defaults to cwd. */
  markdownBaseDir?: string | undefined
  /** See RenderVideoOptions.allowLocalImages. */
  allowLocalImages?: boolean | undefined
  signal?: AbortSignal | undefined
}

export interface RenderedFrame {
  time: number
  png: Buffer
}

export interface RenderFramesResult {
  frames: RenderedFrame[]
  width: number
  height: number
  totalDuration: number
  elapsedSeconds: number
  /** Images that did not load and are therefore missing from the frames. */
  imageFailures: ImageLoadFailure[]
}

function progress(
  options: RenderVideoOptions,
  update: RenderProgress,
) {
  options.onProgress?.(update)
}

export function validateMarkdown(markdown: string) {
  if (!markdown.trim()) {
    throw new UsageError("Markdown input is empty.")
  }
  const bytes = Buffer.byteLength(markdown, "utf8")
  if (bytes > MAX_MARKDOWN_BYTES) {
    throw new UsageError(
      `Markdown input is ${bytes} bytes; the limit is ${MAX_MARKDOWN_BYTES} bytes.`,
    )
  }
}

function parseDocument(markdown: string) {
  try {
    return parseMarkdownFull(markdown)
  } catch (error) {
    throw new UsageError(
      `Could not parse markdown input: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }
}

interface BrowserRenderHost {
  load(
    markdown: string,
    options?: {
      imageUrls: Record<string, string>
      narrationDurations: Record<number, number>
    },
  ): Promise<number>
  seek(t: number): Promise<boolean>
  imageFailures(): ImageLoadFailure[]
  totalDuration: number
}

declare global {
  interface Window {
    __mv?: BrowserRenderHost
  }
}

const CAPTURE_SELECTOR = '[data-scene-preview="true"]'

interface CaptureSession {
  pages: Page[]
  imageFailures(): Promise<ImageLoadFailure[]>
  close(): Promise<void>
}

async function closeSilently(close: () => Promise<void>) {
  try {
    await close()
  } catch {
    // Cleanup is best-effort; the original render error is more useful.
  }
}

async function preparePage({
  page,
  url,
  settings,
  markdown,
  imageUrls,
  narrationDurations,
  burnCaptions = false,
}: {
  page: Page
  url: string
  settings: RenderSettings
  markdown: string
  imageUrls: Record<string, string>
  narrationDurations: Record<number, number>
  burnCaptions?: boolean | undefined
}) {
  const query = new URLSearchParams()
  query.set("aspect", settings.aspectRatio)
  if (settings.locale) query.set("locale", settings.locale)
  if (burnCaptions) query.set("burnCaptions", "1")
  const pageUrl = `${url}/?${query.toString()}`

  page.setDefaultTimeout(30_000)
  await page.goto(pageUrl, { waitUntil: "load", timeout: 30_000 })
  await page.waitForFunction(
    () => window.__mv && typeof window.__mv.load === "function",
    undefined,
    { timeout: 30_000 },
  )
  return page.evaluate(
    ([source, loadOptions]) => window.__mv!.load(source, loadOptions),
    [markdown, { imageUrls, narrationDurations }] as const,
  )
}

/**
 * Restrict page network access to the loopback render-page origin. Image
 * scenes can contain arbitrary http(s) URLs; in a hosted worker those URLs
 * would otherwise turn the renderer into an egress/SSRF primitive. Data and
 * blob URLs do not create network egress and remain available.
 */
async function installLoopbackOnlyNetworkPolicy({
  page,
  allowedOrigin,
}: {
  page: Page
  allowedOrigin: string
}) {
  await page.route("**/*", (route) => {
    const requestUrl = route.request().url()
    if (requestUrl.startsWith("data:") || requestUrl.startsWith("blob:")) {
      return route.continue()
    }

    try {
      if (new URL(requestUrl).origin === allowedOrigin) {
        return route.continue()
      }
    } catch {
      // Malformed browser-internal URLs fall through to the deny response.
    }

    return route.fulfill({
      status: 403,
      contentType: "text/plain; charset=utf-8",
      body: "Blocked by the markdown-video renderer network policy",
    })
  })
}

async function openCaptureSession({
  markdown,
  settings,
  plan,
  totalDuration,
  chromiumExecutablePath,
  allowRemoteNetwork = true,
  burnCaptions = false,
  localImages,
  narrationDurations = {},
  pageCount = 1,
}: {
  markdown: string
  settings: RenderSettings
  plan: RenderPlan
  totalDuration: number
  chromiumExecutablePath?: string | undefined
  allowRemoteNetwork?: boolean | undefined
  burnCaptions?: boolean | undefined
  localImages: LocalImages
  narrationDurations?: Record<number, number> | undefined
  pageCount?: number | undefined
}): Promise<CaptureSession> {
  let server: RenderPageServer | null = null
  let browser: Browser | null = null

  try {
    server = await serveRenderPage({ media: localImages.files })
    browser = await openChromium(chromiumExecutablePath)

    const context = await browser.newContext({
      viewport: {
        width: plan.layoutWidth,
        height: Math.ceil(plan.layoutHeight),
      },
      deviceScaleFactor: plan.captureScale,
      reducedMotion: "reduce",
      colorScheme: "dark",
    })
    const { url } = server
    const openPage = async () => {
      const page = await context.newPage()
      if (!allowRemoteNetwork) {
        await installLoopbackOnlyNetworkPolicy({
          page,
          allowedOrigin: new URL(url).origin,
        })
      }

      const browserDuration = await preparePage({
        page,
        url,
        settings,
        markdown,
        imageUrls: localImages.urls,
        narrationDurations,
        burnCaptions,
      })
      if (Math.abs(browserDuration - totalDuration) > 1e-6) {
        throw new RenderError(
          `Browser parse duration (${browserDuration}) did not match CLI parse duration (${totalDuration}).`,
        )
      }
      await page
        .locator(CAPTURE_SELECTOR)
        .waitFor({ state: "visible", timeout: 30_000 })
      return page
    }
    const pages = await Promise.all(Array.from({ length: pageCount }, openPage))

    return {
      pages,
      async imageFailures() {
        const failures = (await Promise.all(pages.map(readImageFailures))).flat()
        const bySource = new Map(failures.map((failure) => [failure.src, failure]))
        return [...bySource.values()].map((failure) => {
          const detail = localImages.problems.get(failure.src)
          return detail ? { ...failure, detail } : failure
        })
      },
      async close() {
        if (browser) await closeSilently(() => browser!.close())
        if (server) await closeSilently(() => server!.close())
      },
    }
  } catch (error) {
    if (browser) await closeSilently(() => browser!.close())
    if (server) await closeSilently(() => server!.close())
    throw error
  }
}

async function resolveLocalImages(
  parsed: ReturnType<typeof parseMarkdownFull>,
  options: Pick<RenderVideoOptions, "cwd" | "markdownBaseDir" | "allowLocalImages">,
): Promise<LocalImages> {
  const cwd = path.resolve(options.cwd ?? process.cwd())
  return prepareLocalImages({
    sources: options.allowLocalImages ? collectImageSources(parsed.scenes) : [],
    baseDir: path.resolve(cwd, options.markdownBaseDir ?? cwd),
    cwd,
  })
}

function resolveConcurrency(
  requested: number | undefined,
  totalFrames: number,
  plan: RenderPlan,
) {
  if (requested === undefined) {
    return defaultCaptureConcurrency({
      totalFrames,
      pixelsPerFrame: plan.width * plan.height,
    })
  }
  if (
    !Number.isInteger(requested) ||
    requested < 1 ||
    requested > MAX_CAPTURE_CONCURRENCY
  ) {
    throw new UsageError(
      `Concurrency must be an integer from 1 through ${MAX_CAPTURE_CONCURRENCY}.`,
    )
  }
  return requested
}

function readImageFailures(page: Page) {
  return page.evaluate(() => window.__mv!.imageFailures())
}

function validateRenderInput({
  markdown,
  fps,
}: {
  markdown: string
  fps: number
}) {
  return validateParsedInput(parseDocument(markdown), fps)
}

function validateParsedInput(parsed: ReturnType<typeof parseDocument>, fps: number) {
  const scenes = parsed.scenes
  const totalDuration = scenes.reduce(
    (sum, scene) => sum + scene.duration,
    0,
  )
  const validation = validateExportInput({
    sceneCount: scenes.length,
    totalDuration,
    fps,
  })
  if (!validation.valid) {
    throw new UsageError(validation.reason ?? "Input cannot be exported.")
  }

  return { parsed, scenes, totalDuration, validation }
}

export async function renderVideo(
  options: RenderVideoOptions,
): Promise<RenderVideoResult> {
  const started = performance.now()
  validateMarkdown(options.markdown)
  const settings = resolveRenderSettings(options)
  const cwd = path.resolve(options.cwd ?? process.cwd())
  const document = validateRenderInput({
    markdown: options.markdown,
    fps: settings.fps,
  }).parsed

  const plan = createRenderPlan({
    resolution: settings.resolution,
    projectAspectRatio: settings.aspectRatio,
    format: settings.format,
    quality: settings.quality,
  })
  const outputPath = resolveOutputPath({
    outputPath: options.outputPath,
    cwd,
    format: settings.format,
    overwrite: settings.overwrite,
    allowOutsideCwd: settings.allowOutsideCwd,
  })
  await mkdir(path.dirname(outputPath), { recursive: true })
  // Encode beside the destination and move the result there when it is complete,
  // so a render that fails or is cancelled leaves an existing file untouched.
  const destination = existsSync(outputPath) ? realpathSync(outputPath) : outputPath
  const encodePath = path.join(
    path.dirname(destination),
    `.${randomUUID()}.partial${path.extname(destination)}`,
  )

  const captionsFor = (source: typeof document) =>
    generateCaptionSidecars(source, { activeLocale: settings.locale ?? null })
  const hasCaptions = captionsFor(document).cues.length > 0
  const sidecarPaths = captionSidecarPathsForOutput(outputPath)
  if (hasCaptions && !settings.overwrite) {
    for (const captionPath of [sidecarPaths.srtPath, sidecarPaths.vttPath]) {
      if (existsSync(captionPath)) {
        throw new UsageError(
          `Caption sidecar already exists: ${captionPath} (use --overwrite to replace it).`,
        )
      }
    }
  }

  const executable = options.ffmpegPath ?? process.env.FFMPEG_BIN ?? "ffmpeg"
  const music = settings.format === "gif" ? undefined : document.music
  const mediaTempDir = music !== undefined
    ? await mkdtemp(path.join(tmpdir(), "markdown-video-media-"))
    : null

  const prepareInputs = async () => {
    // Speech can cost money, so it comes after the checks that can reject a render.
    const preparedMusic = music && mediaTempDir
      ? await prepareMusicInput({
          music,
          markdownBaseDir: path.resolve(options.markdownBaseDir ?? cwd),
          tempDir: mediaTempDir,
          allowExternalMusic: options.allowRemoteNetwork ?? true,
        })
      : undefined
    await assertFfmpegReady(executable)
    const narration = options.narration && settings.format !== "gif"
      ? await prepareNarration({
          scenes: document.scenes,
          options: options.narration,
          ffmpegPath: executable,
          cacheDir: options.voiceCacheDir,
          signal: options.signal,
        })
      : []
    const narrationDurations = Object.fromEntries(
      narration.map(({ sceneIndex, duration }) => [sceneIndex, duration]),
    )
    const { parsed, totalDuration, validation } = validateParsedInput(
      { ...document, scenes: applyNarrationDurations(document.scenes, narrationDurations) },
      settings.fps,
    )
    const fps = validation.outputFps
    const { segments } = getTimelineSegments(parsed.scenes)
    const ffmpegArgs = buildFfmpegArgs({
      plan,
      format: settings.format,
      quality: settings.quality,
      speed: settings.speed,
      fps,
      totalDuration,
      outputPath: encodePath,
      overwrite: settings.overwrite,
      ...(preparedMusic ? { music: { ...music!, inputPath: preparedMusic.inputPath } } : {}),
      narration: narration.map(({ sceneIndex, pcmPath }) => ({
        pcmPath,
        startTime: segments[sceneIndex]!.startTime,
      })),
    })
    return {
      preparedMusic,
      narration,
      narrationDurations,
      parsed,
      totalDuration,
      fps,
      totalFrames: validation.totalFrameCount,
      pageCount: resolveConcurrency(options.concurrency, validation.totalFrameCount, plan),
      ffmpegArgs,
    }
  }

  let inputs: Awaited<ReturnType<typeof prepareInputs>>
  try {
    inputs = await prepareInputs()
  } catch (error) {
    if (mediaTempDir) await rm(mediaTempDir, { recursive: true, force: true })
    throw error
  }
  const {
    preparedMusic,
    narration,
    narrationDurations,
    parsed,
    totalDuration,
    fps,
    totalFrames,
    pageCount,
    ffmpegArgs,
  } = inputs
  const captionSidecars = captionsFor(parsed)

  // Burn-in is a capture-time DOM composition flag threaded to the render
  // page, not an encode-time ffmpeg concern: frames reaching ffmpeg already
  // contain the captions, so no subtitles filter, libass build, or font
  // provisioning is involved on the encoding path.
  const shouldBurnCaptions = options.burnCaptions === true && hasCaptions

  let session: CaptureSession | null = null
  let ffmpeg: FFmpegProcess | null = null
  let encodingStarted = false

  progress(options, {
    phase: "preparing",
    frame: 0,
    totalFrames,
    percent: 0,
  })

  try {
    throwIfAborted(options.signal)
    session = await openCaptureSession({
      markdown: options.markdown,
      settings,
      plan,
      totalDuration,
      chromiumExecutablePath: options.chromiumExecutablePath,
      allowRemoteNetwork: options.allowRemoteNetwork ?? true,
      burnCaptions: shouldBurnCaptions,
      localImages: await resolveLocalImages(parsed, options),
      narrationDurations,
      pageCount,
    })

    ffmpeg = startFfmpeg(executable, ffmpegArgs, {
      ...(mediaTempDir ? { cwd: mediaTempDir } : {}),
    })
    encodingStarted = true

    const quality = Math.round(plan.frameQuality * 100)
    const openSession = session
    const encoder = ffmpeg
    const sources = await Promise.all(
      session.pages.map(async (page): Promise<FrameSource> => ({
        seek: async (time) => {
          const changed = await page.evaluate((t) => window.__mv!.seek(t), time)
          if (options.failOnImageError) {
            const [failure] = await openSession.imageFailures()
            if (failure) throw new RenderError(imageFailureMessage(failure))
          }
          return changed
        },
        capture: await createPageCapture(page, {
          selector: CAPTURE_SELECTOR,
          quality,
          scale: plan.captureScale,
        }),
      })),
    )
    await captureFrames({
      sources,
      totalFrames,
      frameTime: (frame) => Math.min(frame / fps, totalDuration),
      signal: options.signal,
      writeFrame: async (jpeg, frame) => {
        await encoder.writeFrame(jpeg)
        progress(options, {
          phase: "capturing",
          frame: frame + 1,
          totalFrames,
          percent: ((frame + 1) / totalFrames) * 100,
        })
      },
    })

    const imageFailures = await session.imageFailures()

    progress(options, {
      phase: "encoding",
      frame: totalFrames,
      totalFrames,
      percent: 100,
    })
    await ffmpeg.finish()
    encodingStarted = false
    throwIfAborted(options.signal)
    if (!settings.overwrite && existsSync(outputPath)) {
      throw new UsageError(`Output already exists: ${outputPath} (use --overwrite to replace it).`)
    }
    await rename(encodePath, destination)

    if (hasCaptions) {
      await writeFile(sidecarPaths.srtPath, captionSidecars.srt, "utf8")
      await writeFile(sidecarPaths.vttPath, captionSidecars.vtt, "utf8")
    }

    const elapsedSeconds = (performance.now() - started) / 1000
    progress(options, {
      phase: "complete",
      frame: totalFrames,
      totalFrames,
      percent: 100,
    })
    return {
      outputPath,
      format: settings.format,
      width: plan.width,
      height: plan.height,
      fps,
      totalFrames,
      totalDuration,
      elapsedSeconds,
      captionCount: captionSidecars.cues.length,
      captionPaths: hasCaptions ? sidecarPaths : undefined,
      hasAudio: preparedMusic !== undefined || narration.length > 0,
      silentNarrationCount:
        settings.format === "gif"
          ? 0
          : document.scenes.filter((scene) => scene.voice).length - narration.length,
      captionsBurnedIn: shouldBurnCaptions,
      imageFailures,
    }
  } catch (error) {
    ffmpeg?.abort()
    await unlink(encodePath).catch(() => undefined)
    throw error
  } finally {
    if (encodingStarted) ffmpeg?.abort()
    if (session) await closeSilently(() => session!.close())
    if (mediaTempDir) await rm(mediaTempDir, { recursive: true, force: true })
  }
}

/**
 * Render a browser-quality mp4 without requiring the caller to choose or
 * protect an output path. The file still passes through a short-lived private
 * temporary directory because native ffmpeg needs a seekable output target;
 * the directory is removed before this function returns or rejects.
 */
export async function renderVideoToBuffer(
  options: RenderVideoBufferOptions,
): Promise<RenderVideoBufferResult> {
  if (
    options.maxOutputBytes !== undefined &&
    (!Number.isFinite(options.maxOutputBytes) || options.maxOutputBytes <= 0)
  ) {
    throw new UsageError("maxOutputBytes must be a positive finite number.")
  }

  const tempDir = await mkdtemp(path.join(tmpdir(), "markdown-video-render-"))
  try {
    const result = await renderVideo({
      ...options,
      outputPath: "render.mp4",
      cwd: tempDir,
      format: "mp4",
      overwrite: false,
      allowOutsideCwd: false,
    })
    const outputStats = await stat(result.outputPath)
    if (
      options.maxOutputBytes !== undefined &&
      outputStats.size > options.maxOutputBytes
    ) {
      throw new RenderError(
        `Rendered mp4 is ${outputStats.size} bytes; the limit is ${options.maxOutputBytes} bytes.`,
      )
    }

    return {
      mp4: await readFile(result.outputPath),
      format: "mp4",
      width: result.width,
      height: result.height,
      fps: result.fps,
      totalFrames: result.totalFrames,
      totalDuration: result.totalDuration,
      elapsedSeconds: result.elapsedSeconds,
      sizeBytes: outputStats.size,
      imageFailures: result.imageFailures,
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

function defaultPreviewTimes(totalDuration: number) {
  return Array.from(
    { length: DEFAULT_PREVIEW_FRAME_COUNT },
    (_, index) => (index / (DEFAULT_PREVIEW_FRAME_COUNT - 1)) * totalDuration,
  )
}

function validateFrameTimes(
  times: number[] | undefined,
  {
    noun,
    maxFrameCount,
  }: {
    noun: string
    maxFrameCount?: number | undefined
  },
) {
  if (times === undefined) return
  if (!Array.isArray(times) || times.length === 0) {
    throw new UsageError(`At least one ${noun} frame time is required.`)
  }
  if (maxFrameCount !== undefined && times.length > maxFrameCount) {
    throw new UsageError(
      `At most ${maxFrameCount} ${noun} frames can be rendered per request.`,
    )
  }
  for (const time of times) {
    if (!Number.isFinite(time) || time < 0) {
      throw new UsageError(`${noun} frame times must be finite non-negative numbers.`)
    }
  }
}

/**
 * Capture lossless PNG screenshots at explicit exact timeline times without
 * applying the user-facing preview batch-size cap. This is shared by the diff
 * command, which still uses one browser/server session for the whole batch.
 * It is intentionally not re-exported from the package's public index.
 */
export async function renderExactFrames(
  options: RenderFramesOptions,
): Promise<RenderFramesResult> {
  const started = performance.now()
  validateMarkdown(options.markdown)
  validateFrameTimes(options.times, { noun: "Exact" })

  const settings = resolveRenderSettings({
    resolution: options.resolution,
    aspectRatio: options.aspectRatio,
    locale: options.locale,
    quality: "high",
    speed: "balanced",
    format: "mp4",
    fps: 30,
  })
  const { parsed, totalDuration } = validateRenderInput({
    markdown: options.markdown,
    fps: settings.fps,
  })
  const plan = createRenderPlan({
    resolution: settings.resolution,
    projectAspectRatio: settings.aspectRatio,
    format: settings.format,
    quality: settings.quality,
  })

  const times = options.times ?? defaultPreviewTimes(totalDuration)
  for (const time of times) {
    if (time - totalDuration > 1e-9) {
      throw new UsageError(
        `Preview frame time ${time}s is beyond the ${totalDuration}s video duration.`,
      )
    }
  }

  let session: CaptureSession | null = null
  try {
    throwIfAborted(options.signal)
    session = await openCaptureSession({
      markdown: options.markdown,
      settings,
      plan,
      totalDuration,
      chromiumExecutablePath: options.chromiumExecutablePath,
      allowRemoteNetwork: options.allowRemoteNetwork ?? true,
      localImages: await resolveLocalImages(parsed, options),
    })
    const page = session.pages[0]!
    const captureTarget = page.locator(CAPTURE_SELECTOR)

    const frames: RenderedFrame[] = []
    for (const requestedTime of times) {
      throwIfAborted(options.signal)
      const time = Math.min(requestedTime, totalDuration)
      await page.evaluate((t) => window.__mv!.seek(t), time)
      const png = await captureTarget.screenshot({
        type: "png",
        scale: "device",
      })
      if (
        png.length < 8 ||
        png[0] !== 0x89 ||
        png[1] !== 0x50 ||
        png[2] !== 0x4e ||
        png[3] !== 0x47
      ) {
        throw new RenderError(
          `Playwright returned invalid PNG data for preview time ${requestedTime}.`,
        )
      }
      frames.push({ time, png })
    }

    return {
      frames,
      width: plan.width,
      height: plan.height,
      totalDuration,
      imageFailures: await session.imageFailures(),
      elapsedSeconds: (performance.now() - started) / 1000,
    }
  } finally {
    if (session) await closeSilently(() => session!.close())
  }
}

/**
 * Capture lossless PNG screenshots at exact timeline times. This deliberately
 * does not extract frames from a rendered mp4: direct screenshots avoid a lossy
 * encode/decode round trip and cost only the requested frames. The public
 * preview command is intentionally capped because JSON/base64 output grows
 * quickly; larger internal batches use renderExactFrames above.
 */
export async function renderFrames(
  options: RenderFramesOptions,
): Promise<RenderFramesResult> {
  validateFrameTimes(options.times, {
    noun: "Preview",
    maxFrameCount: MAX_PREVIEW_FRAME_COUNT,
  })
  return renderExactFrames(options)
}
